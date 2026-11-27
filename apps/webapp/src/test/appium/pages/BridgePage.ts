import { browser, $, $$ } from '@wdio/globals';
import { isAddress, type Address } from 'viem';
import { usdsL2Address } from '@/hooks/generated';
import { NetworkName } from '../../e2e/utils/constants';
import { setErc20Balance } from '../../e2e/utils/setBalance';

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

  async connect() {
    await browser.waitUntil(
      async () => {
        if (/0x/.test(await this.chipText())) return true;
        try {
          await clickVisibleButton('Connect Mock Wallet');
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

  async switchChain(chainName: CctpSource['chainName']) {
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
    const funded = await this.waitForBalance(30_000);
    if (funded) return;
    await this.fundSource(source.network);
    await this.openConnected(source);
    if (!(await this.waitForBalance(30_000))) {
      throw new Error('USDS balance is still zero after funding the connected address on the source fork');
    }
  }

  async openReview(amount: string) {
    await this.dismissToasts();
    const input = $('[data-testid="bridge-from-amount"]');
    await input.waitForDisplayed();
    await input.setValue(amount);
    await browser.execute(
      (el: HTMLElement, value: string) => {
        if (!(el instanceof HTMLInputElement)) return;
        if (el.value !== value) {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        el.blur();
      },
      input,
      amount
    );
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

  private async fundSource(network: CctpSource['network']) {
    const chainId = USDS_CHAIN_ID[network];
    await setErc20Balance(usdsL2Address[chainId], '100', 18, network, await this.connectedAddress());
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
