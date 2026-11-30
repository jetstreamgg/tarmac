import { browser, $, $$ } from '@wdio/globals';
import { isAddress, type Address } from 'viem';
import { NetworkName } from '../../e2e/utils/constants';

const USDS_CHAIN_ID = {
  [NetworkName.base]: 8453,
  [NetworkName.optimism]: 10,
  [NetworkName.unichain]: 130,
  [NetworkName.arbitrum]: 42161
} as const;

export type CctpSource = {
  chainName: 'Tenderly Base' | 'Tenderly Arbitrum' | 'Tenderly Optimism' | 'Tenderly Unichain';
  /** Visible network name on the From control. Base is "Base"; Optimism is "OP Mainnet". */
  sourceLabel: string;
  network: keyof typeof USDS_CHAIN_ID;
};

/** Clicks by test id inside the page, so a control at the screen edge is still reached. */
const clickInPage = async (testId: string) => {
  const clicked = await browser.execute((id: string) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!(el instanceof HTMLElement)) return false;
    el.click();
    return true;
  }, testId);
  if (!clicked) throw new Error(`No element [data-testid="${testId}"] to click`);
};

const clickVisibleButton = async (label: string) => {
  const buttons = await $$('button');
  for (const button of buttons) {
    if ((await button.getText()).trim() !== label) continue;
    if (!(await button.isDisplayed())) continue;
    await button.click();
    return;
  }
  throw new Error(`No visible button "${label}"`);
};

/** Chrome on a phone, for /convert?tab=bridge. Selectors stay here. */
export class BridgePage {
  async open() {
    await browser.url('/convert?tab=bridge');
    // Module init already cleared storage. Set the flag before the migration toast can cover Review.
    await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
    await $('[data-testid="bridge-panel"]').waitForDisplayed({ timeout: 30_000 });
  }

  async connect(options?: { batch?: boolean }) {
    const label = options?.batch ? 'Connect Batch Mock Wallet' : 'Connect Mock Wallet';
    await browser.waitUntil(
      async () => {
        if (/0x/.test(await this.chipText())) return true;
        try {
          await clickVisibleButton(label);
        } catch {
          return false;
        }
        const terms = $('[data-testid="terms-modal"]');
        if ((await terms.isExisting()) && (await terms.isDisplayed())) {
          await terms.$('[role="checkbox"]').click();
          await clickVisibleButton('Agree and continue');
        }
        return /0x/.test(await this.chipText());
      },
      { timeout: 90_000, interval: 1_000, timeoutMsg: 'Mock wallet did not connect' }
    );
  }

  /** Stays on Tenderly Mainnet, where a native deposit starts. The claimed pool account is already funded. */
  async gotoConnected(options?: { batch?: boolean }) {
    await this.open();
    await this.connect(options);
    if (!(await this.waitForBalance(30_000))) {
      throw new Error('USDS balance did not load for the connected account');
    }
  }

  async selectDestination(network: 'ethereum' | 'base' | 'optimism' | 'unichain' | 'arbitrum') {
    await this.chooseNetwork('bridge-to-network', network);
  }

  async selectSource(network: 'ethereum' | 'base' | 'optimism' | 'unichain' | 'arbitrum') {
    await this.chooseNetwork('bridge-from-network', network);
  }

  async fillAmount(amount: string) {
    const input = $('[data-testid="bridge-from-amount"]');
    await input.waitForDisplayed();
    // Typing reaches React. The field is transparent, so a refused clear must not fail the test.
    try {
      await input.setValue(amount);
    } catch {
      // element.clear is not interactable on this input. The script below still sets it.
    }
    await browser.execute((value: string) => {
      const field = document.querySelector('[data-testid="bridge-from-amount"]');
      if (!(field instanceof HTMLInputElement)) return;
      if (field.value.replace(/,/g, '') === value) {
        field.blur();
        return;
      }
      const tracker = (field as HTMLInputElement & { _valueTracker?: { setValue: (next: string) => void } })
        ._valueTracker;
      tracker?.setValue('__');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.blur();
    }, amount);
  }

  async amountValue() {
    return $('[data-testid="bridge-from-amount"]').getValue();
  }

  async reviewEnabled() {
    return $('[data-testid="bridge-review-cta"]').isEnabled();
  }

  async clickReview() {
    const review = $('[data-testid="bridge-review-cta"]');
    await review.waitForEnabled({ timeout: 30_000 });
    await review.click();
    await $('[data-testid="bridge-modal-review"]').waitForDisplayed();
  }

  async pickSkyLink(footnote: string) {
    await $('[data-testid="bridge-modal-route-toggle"]').click();
    await $('[data-testid="bridge-route-picker"]').waitForDisplayed();
    const option = $('[data-testid="bridge-route-option-native"]');
    await option.waitForEnabled({ timeout: 30_000 });
    await option.click();
    const row = await this.modalRow('Bridge type');
    if (!row.includes('SkyLink')) throw new Error(`Bridge type row was "${row}"`);
    const note = await $('[data-testid="bridge-modal-footnote"]').getText();
    if (!note.includes(footnote)) throw new Error(`Footnote was "${note}"`);
  }

  async setRecipient(address: string) {
    const input = $('[data-testid="bridge-recipient-input"]');
    if (!(await input.isExisting()) || !(await input.isDisplayed())) {
      await $('[data-testid="bridge-recipient-button"]').click();
      await input.waitForDisplayed();
    }
    await input.setValue(address);
  }

  async modalRow(label: string) {
    return $('[data-testid="bridge-modal-row-' + label + '"]').getText();
  }

  async text(testId: string) {
    const el = $(`[data-testid="${testId}"]`);
    if (!(await el.isExisting())) return '';
    return (await el.getText()).trim();
  }

  async count(testId: string) {
    return (await $$(`[data-testid="${testId}"]`)).length;
  }

  async enabled(testId: string) {
    return $(`[data-testid="${testId}"]`).isEnabled();
  }

  async attribute(testId: string, name: string) {
    return $(`[data-testid="${testId}"]`).getAttribute(name);
  }

  async clickTestId(testId: string) {
    const el = $(`[data-testid="${testId}"]`);
    await el.waitForDisplayed();
    await clickInPage(testId);
  }

  async dialogText() {
    const dialog = $('[role="dialog"]');
    if (!(await dialog.isExisting())) return '';
    return dialog.getText();
  }

  async clickButton(label: string) {
    await clickVisibleButton(label);
  }

  async card(label: string) {
    const cards = await $$('[data-testid="pending-bridge-card"]');
    for (const card of cards) {
      if ((await card.getText()).includes(label)) return card;
    }
    return undefined;
  }

  async cardCount() {
    return (await $$('[data-testid="pending-bridge-card"]')).length;
  }

  async cardStatus(label: string) {
    const card = await this.card(label);
    if (!card) return '';
    try {
      return (await card.$('[data-testid="pending-bridge-status"]').getText()).trim();
    } catch {
      return '';
    }
  }

  async cardText(label: string) {
    const card = await this.card(label);
    return card ? card.getText() : '';
  }

  async clickCardAction(label: string) {
    const card = await this.card(label);
    if (!card) throw new Error(`No card for ${label}`);
    await card.$('[data-testid="pending-bridge-action"]').click();
  }

  async expectCardStatus(label: string, status: string, timeout: number) {
    await browser.waitUntil(async () => (await this.cardStatus(label)) === status, {
      timeout,
      interval: 1_000,
      timeoutMsg: `${label} card did not become "${status}"`
    });
  }

  async openActivity() {
    await $('[data-testid="wallet-chip"]').click();
    await this.clickTestId('wallet-drawer-tab-activity');
  }

  async disconnect() {
    await $('[data-testid="wallet-chip"]').click();
    await this.clickTestId('wallet-drawer-disconnect');
    await browser.waitUntil(async () => !/0x/.test(await this.chipText()), {
      timeout: 15_000,
      timeoutMsg: 'Wallet chip still shows an address after disconnect'
    });
  }

  async expectSheet() {
    const sheet = $('[data-slot="sheet-content"]');
    await sheet.waitForDisplayed({ timeout: 15_000 });
    await browser.waitUntil(
      async () => {
        const bottom = (await sheet.getLocation('y')) + (await sheet.getSize('height'));
        const viewport = await browser.execute(() => window.innerHeight);
        return Math.abs(bottom - viewport) < 48;
      },
      { timeout: 10_000, timeoutMsg: 'The open panel is not a bottom sheet' }
    );
  }

  async switchChain(chainName: string) {
    await browser.execute(async (name: string) => {
      const trigger = window.__MOCK_SWITCH_CHAIN__;
      if (!trigger) throw new Error('Mock wallet switch hook is missing. Is VITE_USE_MOCK_WALLET on?');
      await trigger(name);
    }, chainName);
    await browser.waitUntil(
      async () => (await browser.execute(() => window.__MOCK_APP_CHAIN__?.().name)) === chainName,
      { timeout: 15_000, timeoutMsg: `Wallet did not switch to ${chainName}` }
    );
  }

  /** The full address. On a phone the chip shortens it; the mock-wallet button does not. */
  async connectedAddress(): Promise<Address> {
    const buttons = await $$('button');
    for (const button of buttons) {
      if (!(await button.isDisplayed())) continue;
      const text = (await button.getText()).trim();
      if (isAddress(text)) return text;
    }
    throw new Error('The connected mock wallet did not show its address');
  }

  async prepare(source: CctpSource) {
    await this.openConnected(source);
    if (!(await this.waitForBalance(30_000))) {
      throw new Error('USDS balance did not load for the connected account on the source fork');
    }
  }

  async openReview(amount: string) {
    await this.dismissToasts();
    await this.fillAmount(amount);
    const review = $('[data-testid="bridge-review-cta"]');
    await review.waitForEnabled({ timeout: 30_000 });
    if ((await review.getText()).trim() !== 'Review') {
      throw new Error(`Review control read "${await review.getText()}"`);
    }
    await review.click();
    await $('[data-testid="bridge-modal-review"]').waitForDisplayed();
  }

  async expectCctpReview(title?: string) {
    const row = await $('[data-testid="bridge-modal-row-Bridge type"]').getText();
    if (!row.includes('CCTP')) throw new Error(`Bridge type row was "${row}"`);
    if (!title) return;
    const dialog = await $('[role="dialog"]').getText();
    if (!dialog.includes(title)) throw new Error(`Dialog was missing "${title}"`);
  }

  async confirm() {
    await clickVisibleButton('Confirm');
  }

  async expectSuccess(title: string, timeout = 90_000) {
    await browser.waitUntil(
      async () => {
        const toasts = await $$('[data-testid="transaction-success-toast"]');
        for (const toast of toasts) {
          if ((await toast.getText()).includes(title)) return true;
        }
        return false;
      },
      { timeout, interval: 1_000, timeoutMsg: `No success toast "${title}"` }
    );
    await this.dismissToasts();
  }

  /** The card is up. Fork Iris can sign before the first read, so Ready counts as well as Pending. */
  async expectEthereumCard(timeout = 30_000) {
    await browser.waitUntil(
      async () => {
        const status = await this.ethereumStatus();
        return status === 'Pending' || status === 'Ready to claim';
      },
      { timeout, interval: 1_000, timeoutMsg: 'Ethereum card did not appear' }
    );
  }

  async expectEthereumStatus(status: string, timeout: number) {
    await browser.waitUntil(async () => (await this.ethereumStatus()) === status, {
      timeout,
      interval: 1_000,
      timeoutMsg: `Ethereum card did not become "${status}"`
    });
  }

  async claim() {
    await browser.waitUntil(async () => (await this.claimLabel()) === 'Claim', {
      timeout: 15_000,
      timeoutMsg: 'Claim action did not appear'
    });
    const card = await this.ethereumCard();
    if (!card) throw new Error('Ethereum card disappeared before Claim');
    await card.$('[data-testid="pending-bridge-action"]').click();
  }

  async expectEthereumCardGone() {
    await browser.waitUntil(async () => (await this.ethereumCard()) === undefined, {
      timeout: 60_000,
      interval: 1_000,
      timeoutMsg: 'Ethereum card stayed open after the claim'
    });
  }

  private async chooseNetwork(testId: string, network: string) {
    await $(`[data-testid="${testId}"]`).waitForDisplayed();
    // The control sits under the browser chrome on a phone. A coordinate click misses it and can drop the session.
    await clickInPage(testId);
    const option = $(`[data-testid="${testId}-${network}"]`);
    await option.waitForDisplayed({ timeout: 10_000 });
    await clickInPage(`${testId}-${network}`);
  }

  private async openConnected(source: CctpSource) {
    await this.open();
    await this.connect();
    await this.switchChain(source.chainName);
    await browser.waitUntil(
      async () => {
        try {
          const from = await $('[data-testid="bridge-from-network"]').getText();
          const to = await $('[data-testid="bridge-to-network"]').getText();
          return from.includes(source.sourceLabel) && to.includes('Ethereum');
        } catch {
          return false;
        }
      },
      { timeout: 30_000, timeoutMsg: `Route did not become ${source.sourceLabel} to Ethereum` }
    );
  }

  private async waitForBalance(timeout: number) {
    try {
      await browser.waitUntil(async () => /Balance: .*[1-9]/.test(await this.balanceText()), {
        timeout,
        interval: 1_000
      });
      return true;
    } catch {
      return false;
    }
  }

  private async chipText() {
    try {
      return await $('[data-testid="wallet-chip"]').getText();
    } catch {
      return '';
    }
  }

  private async balanceText() {
    try {
      return await $('[data-testid="bridge-from-balance"]').getText();
    } catch {
      return '';
    }
  }

  private async ethereumCard() {
    const cards = await $$('[data-testid="pending-bridge-card"]');
    for (const card of cards) {
      if ((await card.getText()).includes('Ethereum')) return card;
    }
    return undefined;
  }

  private async ethereumStatus() {
    const card = await this.ethereumCard();
    if (!card) return '';
    try {
      return (await card.$('[data-testid="pending-bridge-status"]').getText()).trim();
    } catch {
      return '';
    }
  }

  private async claimLabel() {
    const card = await this.ethereumCard();
    if (!card) return '';
    const action = card.$('[data-testid="pending-bridge-action"]');
    if (!(await action.isExisting())) return '';
    return (await action.getText()).trim();
  }

  private async dismissToasts() {
    const buttons = await $$('button[aria-label="Close notification"]');
    for (const button of buttons) {
      if (await button.isDisplayed()) {
        try {
          await button.click();
        } catch {
          // The toast can dismiss itself between the check and the click.
        }
      }
    }
  }
}
