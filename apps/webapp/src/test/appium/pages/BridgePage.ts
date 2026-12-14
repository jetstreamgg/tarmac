import { browser, $, $$ } from '@wdio/globals';
import { isAddress, type Address } from 'viem';
import { chromeWasJustRestored, isDevtoolsDisconnect, recoverChrome, visit } from '../visit';

export type CctpSource = {
  chainName: 'Tenderly Base' | 'Tenderly Arbitrum' | 'Tenderly Optimism' | 'Tenderly Unichain';
  /** Visible network name on the From control. Base is "Base"; Optimism is "OP Mainnet". */
  sourceLabel: string;
  network: 'base' | 'optimism' | 'unichain' | 'arbitrum';
};

/** Clicks by test id inside the page, so a control at the screen edge is still reached. */
/** The chip testid is the wrapper. The control that opens the drawer is the button inside it. */
const clickButtonInside = async (testId: string) => {
  const clicked = await browser.execute((id: string) => {
    const root = document.querySelector(`[data-testid="${id}"]`);
    const button = root?.querySelector('button');
    if (!(button instanceof HTMLElement)) return false;
    button.click();
    return true;
  }, testId);
  if (!clicked) throw new Error(`No button inside [data-testid="${testId}"]`);
};

const clickInPage = async (testId: string) => {
  const clicked = await browser.execute((id: string) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!(el instanceof HTMLElement)) return false;
    el.click();
    return true;
  }, testId);
  if (!clicked) throw new Error(`No element [data-testid="${testId}"] to click`);
};

/**
 * A coordinate click on the card's action is intercepted by whatever sits on
 * top of it, and the retry reports success without firing the handler. The
 * page click reaches the button either way.
 */
const clickCardActionInPage = async (label: string) => {
  const result = await browser.execute((wanted: string) => {
    const cards = [...document.querySelectorAll('[data-testid="pending-bridge-card"]')];
    const card = cards.find(el => (el.textContent ?? '').includes(wanted));
    if (!card) return 'missing-card';
    const button = card.querySelector('[data-testid="pending-bridge-action"]');
    if (!(button instanceof HTMLButtonElement)) return 'missing-action';
    if (button.disabled) return 'disabled';
    button.click();
    return 'clicked';
  }, label);
  if (result !== 'clicked') throw new Error(`Could not click the ${label} card action (${result})`);
};

/**
 * A scripted click fires `click` only. Radix selects a tab on `mousedown`, so the
 * Activity trigger needs the press a real click sends.
 */
const pressInPage = async (testId: string) => {
  const pressed = await browser.execute((id: string) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!(el instanceof HTMLElement)) return false;
    el.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1, view: window })
    );
    el.click();
    return true;
  }, testId);
  if (!pressed) throw new Error(`No element [data-testid="${testId}"] to press`);
};

const clickVisibleButton = async (label: string, options?: { enabled?: boolean }) => {
  const clicked = await browser.execute(
    (name: string, requireEnabled: boolean) => {
      const matches = [...document.querySelectorAll('button')].filter(el => {
        if (!(el instanceof HTMLButtonElement)) return false;
        if (requireEnabled && el.disabled) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === name;
      });
      // A fading sheet can leave the button without a box. Prefer one that has one.
      const button = matches.find(el => el.getClientRects().length > 0) ?? matches[0];
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    },
    label,
    options?.enabled ?? false
  );
  if (!clicked) throw new Error(`No visible button "${label}"`);
};

/** Chrome on a phone, for /convert?tab=bridge. Selectors stay here. */
export class BridgePage {
  private chromeRestored = false;

  async open() {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(new URL('/convert?tab=bridge', base).href);
    // The first Safari load of this route is slow. A dropped query leaves Bridge mounted on the
    // inactive tab, and a scripted click does not select it: the tab listens for a mouse press.
    let detail = '';
    await browser.waitUntil(
      async () => {
        try {
          await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
          if (await this.bridgePanelShown()) return true;
          const state = await browser.execute(() => ({
            tab: document.querySelector('[data-testid="convert-tab-bridge"]') instanceof HTMLElement,
            panel: document.querySelector('[data-testid="bridge-panel"]') instanceof HTMLElement
          }));
          const url = await browser.getUrl();
          detail = `url=${url} panel=${state.panel}`;
          if (state.tab) await pressInPage('convert-tab-bridge');
          return await this.bridgePanelShown();
        } catch (error) {
          const message = error instanceof Error ? error.message : 'the page did not answer';
          detail = message.replace(/https?:\/\/\S+/g, 'the page');
          return false;
        }
      },
      { timeout: 90_000, interval: 1_000, timeoutMsg: `Bridge panel did not appear (${detail})` }
    );
  }

  /** The Bridge tab's panel has a box. WebDriver's isDisplayed stays false through Safari's fade. */
  private async bridgePanelShown() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="bridge-panel"]');
      if (!(el instanceof HTMLElement)) return false;
      if (el.closest('[data-state="inactive"]')) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return el.getClientRects().length > 0;
    });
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

  /** The Safe connector reconnects on load. Call it after the device Safe host is stored. */
  async gotoAsSafe() {
    await this.open();
    await this.expectSafeConnected();
    if (!(await this.waitForBalance(30_000))) {
      throw new Error('USDS balance did not load for the Safe');
    }
  }

  async reload() {
    await browser.refresh();
    await this.expectSafeConnected();
  }

  async expectSafeConnected() {
    const terms = $('[data-testid="terms-modal"]');
    await browser.waitUntil(
      async () => {
        if ((await terms.isExisting()) && (await terms.isDisplayed())) {
          await terms.$('[role="checkbox"]').click();
          await clickVisibleButton('Agree and continue');
        }
        return (await this.chipLabel()).includes('safe:0x');
      },
      { timeout: 30_000, interval: 500, timeoutMsg: 'Safe did not connect' }
    );
    await $('[data-testid="bridge-panel"]').waitForDisplayed({ timeout: 30_000 });
  }

  async chipLabel() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }

  async elementTag(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`)?.tagName ?? '',
      testId
    );
  }

  /** Clicks the text inside a control. A label's click is what toggles its checkbox. */
  async clickContaining(testId: string, fragment: string) {
    const clicked = await browser.execute(
      (id: string, text: string) => {
        const root = document.querySelector(`[data-testid="${id}"]`);
        if (!(root instanceof HTMLElement)) return false;
        const nodes = [root, ...root.querySelectorAll('*')];
        const target =
          nodes.find(
            el =>
              el instanceof HTMLElement && el.childElementCount === 0 && (el.textContent ?? '').includes(text)
          ) ?? root;
        if (!(target instanceof HTMLElement)) return false;
        target.click();
        return true;
      },
      testId,
      fragment
    );
    if (!clicked) throw new Error(`No "${fragment}" inside [data-testid="${testId}"]`);
  }

  async confirmDisabled() {
    return browser.execute(() =>
      [...document.querySelectorAll('button')].some(el => {
        if (!(el instanceof HTMLButtonElement) || !el.disabled) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Confirm';
      })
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
      const current = field.value.replace(/,/g, '');
      // WebDriver's clear can blank the DOM without an input event. React then
      // keeps the old amount, and on a phone the percent chips stay hidden.
      if (value !== '' && current === value) {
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
    await $('[data-testid="bridge-modal-route-toggle"]').waitForDisplayed();
    // A coordinate tap misses the toggle under the phone browser chrome.
    await clickInPage('bridge-modal-route-toggle');
    await $('[data-testid="bridge-route-picker"]').waitForDisplayed();
    await $('[data-testid="bridge-route-option-native"]').waitForEnabled({ timeout: 30_000 });
    await clickInPage('bridge-route-option-native');
    // The review slides back in. WebDriver's getText is empty while it is still transparent.
    let row = '';
    await browser
      .waitUntil(
        async () => {
          row = await browser.execute(() => {
            const el = document.querySelector('[data-testid="bridge-modal-row-Bridge type"]');
            return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
          });
          return row.includes('SkyLink');
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Bridge type row was "${row}"`);
      });
    let note = '';
    await browser
      .waitUntil(
        async () => {
          note = await browser.execute(() => {
            const el = document.querySelector('[data-testid="bridge-modal-footnote"]');
            return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
          });
          return note.includes(footnote);
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Footnote was "${note}"`);
      });
  }

  async setRecipient(address: string) {
    const open = await browser.execute(
      () => document.querySelector('[data-testid="bridge-recipient-input"]') instanceof HTMLInputElement
    );
    if (!open) {
      // A coordinate tap misses this 28px control under the phone browser chrome.
      await clickInPage('bridge-recipient-button');
      await browser.waitUntil(
        async () =>
          browser.execute(
            () => document.querySelector('[data-testid="bridge-recipient-input"]') instanceof HTMLInputElement
          ),
        { timeout: 15_000, timeoutMsg: 'The recipient field did not open' }
      );
    }
    await browser.execute((value: string) => {
      const field = document.querySelector('[data-testid="bridge-recipient-input"]');
      if (!(field instanceof HTMLInputElement)) return;
      const tracker = (field as HTMLInputElement & { _valueTracker?: { setValue: (next: string) => void } })
        ._valueTracker;
      tracker?.setValue('__');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }, address);
  }

  async modalRow(label: string) {
    // textContent: WebDriver getText is empty while the review is still fading in.
    return browser.execute((name: string) => {
      const el = document.querySelector(`[data-testid="bridge-modal-row-${name}"]`);
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    }, label);
  }

  async text(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    }, testId);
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

  /** The page's text, including a toast that sits outside the dialog. */
  async visibleText() {
    return browser.execute(() => (document.body?.textContent ?? '').replace(/\s+/g, ' ').trim());
  }

  /** A button's `disabled` flag. WebDriver's isEnabled treats a covered control as disabled. */
  async controlDisabled(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el instanceof HTMLButtonElement && el.disabled;
    }, testId);
  }

  async dialogText() {
    // textContent of the open dialog. getText is empty while it is fading in.
    return browser.execute(() => {
      const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(el => {
        if (!(el instanceof HTMLElement)) return false;
        if (el.getAttribute('data-state') === 'closed') return false;
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      });
      return dialogs
        .map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
    });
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

  /** The card's text in the page. WebDriver's getText is empty once the card is below the review. */
  private async cardContent(label: string, testId?: string) {
    return browser.execute(
      (wanted: string, id?: string) => {
        const cards = [...document.querySelectorAll('[data-testid="pending-bridge-card"]')];
        const card = cards.find(el => (el.textContent ?? '').includes(wanted));
        const node = id ? card?.querySelector(`[data-testid="${id}"]`) : card;
        return (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
      },
      label,
      testId
    );
  }

  async cardStatus(label: string) {
    return this.cardContent(label, 'pending-bridge-status');
  }

  async cardAction(label: string) {
    return this.cardContent(label, 'pending-bridge-action');
  }

  async cardText(label: string) {
    return this.cardContent(label);
  }

  /** Whether this card offers its action. Null when the card is not in the page. */
  async cardOffersAction(label: string) {
    return browser.execute((wanted: string) => {
      const cards = [...document.querySelectorAll('[data-testid="pending-bridge-card"]')];
      const card = cards.find(el => (el.textContent ?? '').includes(wanted));
      if (!card) return null;
      return !!card.querySelector('[data-testid="pending-bridge-action"]');
    }, label);
  }

  async clickCardAction(label: string) {
    await clickCardActionInPage(label);
  }

  async expectCardStatus(label: string, status: string, timeout: number) {
    let seen = '';
    await browser
      .waitUntil(
        async () => {
          seen = await this.cardStatus(label);
          return seen === status;
        },
        { timeout, interval: 1_000 }
      )
      .catch(() => {
        throw new Error(`${label} card did not become "${status}". Status was "${seen}"`);
      });
  }

  async openWalletDrawer() {
    await clickButtonInside('wallet-chip');
    await $('[data-testid="wallet-drawer"]').waitForDisplayed({ timeout: 15_000 });
  }

  async openActivity() {
    await this.openWalletDrawer();
    const tab = $('[data-testid="wallet-drawer-tab-activity"]');
    await tab.waitForDisplayed();
    await pressInPage('wallet-drawer-tab-activity');
    await browser.waitUntil(async () => (await tab.getAttribute('data-state')) === 'active', {
      timeout: 10_000,
      timeoutMsg: 'Activity tab did not become selected'
    });
  }

  async disconnect() {
    await this.openWalletDrawer();
    await this.clickTestId('wallet-drawer-disconnect');
    await browser.waitUntil(async () => !/0x/.test(await this.chipText()), {
      timeout: 15_000,
      timeoutMsg: 'Wallet chip still shows an address after disconnect'
    });
  }

  async expectSheet() {
    // Measured in the page. WebDriver's rect includes the scroll offset, so a
    // sheet opened from a card below the fold no longer lands on the viewport bottom.
    await browser.waitUntil(
      async () =>
        browser.execute(() => {
          const sheets = [...document.querySelectorAll('[data-slot="sheet-content"]')].filter(el => {
            if (!(el instanceof HTMLElement)) return false;
            const box = el.getBoundingClientRect();
            if (box.width < 1 || box.height < 1) return false;
            const style = getComputedStyle(el);
            return style.visibility !== 'hidden' && style.display !== 'none';
          });
          const sheet = sheets.at(-1);
          if (!sheet) return false;
          const bottom = sheet.getBoundingClientRect().bottom;
          const edges = [window.innerHeight];
          if (window.visualViewport)
            edges.push(window.visualViewport.offsetTop + window.visualViewport.height);
          return edges.some(edge => Math.abs(bottom - edge) < 48);
        }),
      { timeout: 15_000, interval: 200, timeoutMsg: 'The open panel is not a bottom sheet' }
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

  async prepare(source: CctpSource, options?: { batch?: boolean }) {
    await this.openConnected(source, options);
    if (!(await this.waitForBalance(30_000))) {
      throw new Error('USDS balance did not load for the connected account on the source fork');
    }
  }

  async fieldValue(testId: string) {
    return browser.execute((id: string) => {
      const field = document.querySelector(`[data-testid="${id}"]`);
      return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : '';
    }, testId);
  }

  async setField(testId: string, value: string) {
    const set = await browser.execute(
      (id: string, next: string) => {
        const field = document.querySelector(`[data-testid="${id}"]`);
        if (!(field instanceof HTMLInputElement) && !(field instanceof HTMLTextAreaElement)) return false;
        const tracker = (
          field as HTMLInputElement & { _valueTracker?: { setValue: (current: string) => void } }
        )._valueTracker;
        tracker?.setValue('__');
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, next);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      },
      testId,
      value
    );
    if (!set) throw new Error(`No input [data-testid="${testId}"]`);
  }

  /** The claim link opens the lookup on that burn. The page stays disconnected until Connect. */
  async openClaimLink(txHash: string) {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(
      new URL(`/convert?tab=bridge&claim_network=base&claim_tx=${encodeURIComponent(txHash)}`, base).href
    );
    await browser.waitUntil(async () => (await this.fieldValue('bridge-claim-lookup-hash')).length > 0, {
      timeout: 30_000,
      timeoutMsg: 'Claim link did not open the lookup'
    });
  }

  async openConvertTab() {
    await pressInPage('convert-tab-swap');
    await $('[data-testid="convert-form"]').waitForDisplayed({ timeout: 15_000 });
  }

  async elementAttached(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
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
    // getText is empty while the review is still fading in. textContent is already there.
    let row = '';
    await browser
      .waitUntil(
        async () => {
          row = await this.modalRow('Bridge type');
          return row.includes('CCTP');
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Bridge type row was "${row}"`);
      });
    if (!title) return;
    let dialog = '';
    await browser
      .waitUntil(
        async () => {
          dialog = await this.dialogText();
          return dialog.includes(title);
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Dialog was missing "${title}"`);
      });
  }

  /** Confirm stays disabled while the deposit is still being prepared. */
  async waitForConfirm() {
    await browser.waitUntil(
      () =>
        browser.execute(() =>
          [...document.querySelectorAll('button')].some(el => {
            if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
            return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Confirm';
          })
        ),
      { timeout: 60_000, interval: 500, timeoutMsg: 'Confirm stayed disabled' }
    );
  }

  async confirm() {
    // A coordinate tap misses the button under the Safari toolbar.
    await this.waitForConfirm();
    await clickVisibleButton('Confirm', { enabled: true });
  }

  async expectSuccess(title: string, timeout = 90_000) {
    try {
      await browser.waitUntil(
        async () =>
          browser.execute((wanted: string) => {
            return [...document.querySelectorAll('[data-testid="transaction-success-toast"]')].some(el =>
              (el.textContent ?? '').includes(wanted)
            );
          }, title),
        { timeout, interval: 1_000, timeoutMsg: `No success toast "${title}"` }
      );
    } catch (error) {
      const detail = await browser
        .execute(() => {
          const text = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim();
          return text.slice(0, 400);
        })
        .catch(() => '');
      const message = error instanceof Error ? error.message : 'No success toast';
      throw new Error(`${message}. Page was "${detail}"`);
    }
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
    let seen = '';
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try {
        seen = await this.ethereumStatus();
      } catch (error) {
        if (!isDevtoolsDisconnect(error)) throw error;
        // The last read said Pending. Chrome had already died, so that read is stale.
        await this.restoreBridgeAfterDisconnect();
        seen = '';
      }
      if (seen === status) return;
      await browser.pause(1_000);
    }
    throw new Error(`Ethereum card did not become "${status}". Status was "${seen}"`);
  }

  /**
   * A new Chrome session, then the bridge again. The pending card is still in
   * Chrome's localStorage, and the tracker can finish the attestation.
   */
  private async restoreBridgeAfterDisconnect() {
    if (this.chromeRestored) throw new Error('Chrome lost DevTools again while reading the bridge card');
    this.chromeRestored = true;
    // The shared command guard has usually started the new session already.
    if (!chromeWasJustRestored()) {
      console.warn('Chrome lost DevTools while reading the bridge card. Starting a new session.');
      await recoverChrome();
    }
    await this.open();
    await this.connect();
  }

  async claim() {
    await browser.waitUntil(async () => (await this.claimLabel()) === 'Claim', {
      timeout: 15_000,
      timeoutMsg: 'Claim action did not appear'
    });
    await clickCardActionInPage('Ethereum');
  }

  async expectEthereumCardGone(timeout = 60_000) {
    await browser.waitUntil(async () => (await this.ethereumCard()) === undefined, {
      timeout,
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

  private async openConnected(source: CctpSource, options?: { batch?: boolean }) {
    await this.open();
    await this.connect(options);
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
