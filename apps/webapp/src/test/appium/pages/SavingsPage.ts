import { browser, $ } from '@wdio/globals';
import { resetRpcShim } from '../pageRpc';
import { chromeWasJustRestored, isDevtoolsDisconnect, visit } from '../visit';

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

const clickVisibleButton = async (label: string, options?: { enabled?: boolean }) => {
  const clicked = await browser.execute(
    (name: string, requireEnabled: boolean) => {
      const matches = [...document.querySelectorAll('button')].filter(el => {
        if (!(el instanceof HTMLButtonElement)) return false;
        if (requireEnabled && el.disabled) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === name;
      });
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

type Origin = 'USDS' | 'USDC' | 'DAI';

/** Chrome on a phone, for /earn/savings. Selectors stay here. */
export class SavingsPage {
  /** Which dialog the flow opened, so a new Chrome session can open it again. */
  private dialogKind: 'supply' | 'withdraw' | null = null;
  /** Amount and origin already entered. A restored dialog starts empty, so they are put back. */
  private stagedAmount: string | null = null;
  private stagedOrigin: Origin | null = null;
  private reopening = false;
  private restoring = false;
  private replayedAfterDrop = false;

  async open(search = 'geo_module_savings=true') {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    // Playwright fulfills geo-config with savings enabled. The device browser
    // hits the real lookup, and a restrictive answer redirects this URL away.
    // The visit before this one lands on "/" and forwards to Earn; on Safari
    // that forward can replace a savings navigation that is already in flight.
    const target = new URL(`/earn/savings?${search}`, base).href;
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            if (!url.includes('/earn/savings')) {
              await visit(target);
              detail = url;
              return false;
            }
            await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
            if (await this.shellPresent()) return true;
            const heading = await browser.execute(() =>
              (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 180)
            );
            detail = `${url} — ${heading}`;
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : 'the page did not answer';
            // A drop restores the last URL. If that was Earn, load this savings URL again.
            if (isDevtoolsDisconnect(error)) {
              try {
                await visit(target);
              } catch (retry) {
                detail = retry instanceof Error ? retry.message : detail;
              }
            }
            return false;
          }
        },
        { timeout: 90_000, interval: 1_000 }
      );
    } catch {
      throw new Error(`Savings page did not appear (${detail})`);
    }
  }

  /** `/earn/savings?network=tenderlybase`. The geo override keeps a restrictive lookup from leaving the page. */
  async openFromNetworkLink() {
    await this.open('geo_module_savings=true&network=tenderlybase');
  }

  async expectNetworkLabel(label: string) {
    let shown = '';
    await browser
      .waitUntil(
        async () => {
          shown = await browser.execute(() =>
            (document.querySelector('[data-testid="product-detail-network"]')?.textContent ?? '')
              .replace(/\s+/g, ' ')
              .trim()
          );
          return shown.includes(label);
        },
        { timeout: 30_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Network was "${shown}"`);
      });
  }

  /** `network=` is honoured once and then removed. */
  async expectNetworkParamSpent() {
    let url = '';
    await browser
      .waitUntil(
        async () => {
          url = await browser.getUrl();
          return url.includes('/earn/savings') && !/network=/.test(url);
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error('network= stayed on the savings URL');
      });
  }

  async connect() {
    await browser.waitUntil(
      async () => {
        if (/0x/.test(await this.chipText())) return true;
        try {
          await clickVisibleButton('Connect Batch Mock Wallet');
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
  }

  /** A refresh can leave the savings URL. The Safe host is still in session storage. */
  async expectSafeConnected() {
    const url = await browser.getUrl().catch(() => '');
    if (!url.includes('/earn/savings')) await this.open();
    const terms = $('[data-testid="terms-modal"]');
    let chip = '';
    await browser
      .waitUntil(
        async () => {
          if ((await terms.isExisting()) && (await terms.isDisplayed())) {
            await terms.$('[role="checkbox"]').click();
            await clickVisibleButton('Agree and continue');
          }
          chip = await this.chipText();
          return chip.includes('safe:0x');
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Safe did not connect (${chip || 'no wallet chip'})`);
      });
    await browser.waitUntil(async () => this.shellPresent(), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Savings card did not appear for the Safe'
    });
  }

  /** A Safe cannot be switched from the dapp, so the network control is a static pill. */
  async expectStaticNetwork() {
    let tag = '';
    await browser
      .waitUntil(
        async () => {
          tag = await browser.execute(
            () => document.querySelector('[data-testid="product-detail-network"]')?.tagName ?? ''
          );
          return tag === 'SPAN';
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Network control was a ${tag || 'missing element'}`);
      });
  }

  async expectAppChain(chainName: string) {
    let name = '';
    await browser
      .waitUntil(
        async () => {
          name = (await browser.execute(() => window.__MOCK_APP_CHAIN__?.().name)) ?? '';
          return name === chainName;
        },
        { timeout: 15_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`App chain was "${name || 'unknown'}"`);
      });
  }

  /** The claimed pool account is already funded on every fork. Callers pass the Tenderly chain. */
  async gotoConnected(chainName = 'Tenderly Base') {
    await this.open();
    await resetRpcShim();
    await this.connect();
    await this.switchChain(chainName);
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            // A chain switch can be overtaken by Safari's in-flight forward to Earn.
            if (!url.includes('/earn/savings')) {
              detail = url;
              await this.open();
              return false;
            }
            if (await this.shellPresent()) return true;
            detail = await browser.execute(() => {
              const has = (id: string) =>
                document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement;
              const text = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
              return `skeleton=${has('savings-position-card-skeleton')} error=${has('savings-position-card-error')} ${text}`;
            });
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (isDevtoolsDisconnect(error)) {
              try {
                await this.open();
              } catch (retry) {
                detail = retry instanceof Error ? retry.message : detail;
              }
            }
            return false;
          }
        },
        { timeout: 45_000, interval: 500 }
      );
    } catch {
      throw new Error(`Savings card did not appear on ${chainName} (${detail})`);
    }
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

  async supply(amount: string, origin?: Origin) {
    await this.openSupplyModal();
    if (origin) await this.selectOrigin(origin);
    await this.fillAmount(amount);
    await this.reviewAndConfirm();
  }

  async withdraw(amount: string, origin?: Origin) {
    await this.openWithdrawModal();
    if (origin) await this.selectOrigin(origin);
    await this.fillAmount(amount);
    await this.reviewAndConfirm();
  }

  async openSupplyModal() {
    this.noteDialog('supply');
    await browser.waitUntil(
      async () =>
        (await this.present('savings-position-supply')) || (await this.present('savings-supply-cta')),
      { timeout: 30_000, interval: 500, timeoutMsg: 'Supply action did not appear' }
    );
    const clicked = await browser.execute(() => {
      const el = document.querySelector(
        '[data-testid="savings-position-supply"], [data-testid="savings-supply-cta"]'
      );
      if (!(el instanceof HTMLElement)) return false;
      el.click();
      return true;
    });
    if (!clicked) throw new Error('No supply action to click');
    await this.waitForDialog('Supply to Sky Savings');
  }

  async openWithdrawModal() {
    this.noteDialog('withdraw');
    await browser.waitUntil(async () => this.present('savings-position-withdraw'), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Withdraw action did not appear'
    });
    await clickInPage('savings-position-withdraw');
    await this.waitForDialog('Withdraw from Sky Savings');
  }

  async selectOrigin(symbol: Origin) {
    this.stagedOrigin = symbol;
    if (!(await this.originShown(symbol)) && chromeWasJustRestored()) await this.restoreDialogIfNeeded();
    try {
      await this.applyOrigin(symbol);
    } catch (error) {
      if (!chromeWasJustRestored() && !isDevtoolsDisconnect(error)) throw error;
      await this.restoreDialogIfNeeded();
      await this.applyOrigin(symbol);
    }
  }

  /**
   * The closed trigger's typeahead selects the token. A scripted click never
   * reaches Radix's pointerup selection. USDS and USDC both start with U, so
   * that key moves between them; DAI is the D key.
   */
  private async applyOrigin(symbol: Origin) {
    const key = symbol === 'DAI' ? 'D' : 'U';
    const typed = await browser.execute(
      (next: string, letter: string) => {
        const trigger = document.querySelector('[data-testid="savings-origin-select"]');
        if (!(trigger instanceof HTMLElement)) return false;
        if ((trigger.textContent ?? '').includes(next)) return true;
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: letter, bubbles: true, cancelable: true }));
        return true;
      },
      symbol,
      key
    );
    if (!typed) throw new Error('No token selector');
    let shown = '';
    await browser
      .waitUntil(
        async () => {
          shown = await this.text('savings-origin-select');
          return shown.includes(symbol);
        },
        { timeout: 10_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Origin stayed "${shown}"`);
      });
  }

  /**
   * The 100% chip. It is a no-op while the wallet balance is still the unresolved
   * zero, so wait until the balance line has a number and the filled amount is
   * above zero. A dropped DevTools connection reloads the savings page; this
   * wait then finds the chip on that document.
   */
  async fillMax() {
    const waitForChip = () =>
      browser.waitUntil(
        async () => {
          const ready = await browser.execute(() => {
            const open = [...document.querySelectorAll('[role="dialog"]')].find(
              el => el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
            );
            const text = (open?.textContent ?? '').replace(/\s+/g, ' ');
            const chip = document.querySelector('[data-testid="savings-modal-amount-max"]');
            return /Balance:\s*[1-9]/.test(text) && chip instanceof HTMLButtonElement && !chip.disabled;
          });
          if (ready) return true;
          // A drop reloads the savings page and closes the modal. Open it again.
          if (chromeWasJustRestored()) await this.restoreDialogIfNeeded();
          return false;
        },
        { timeout: 30_000, interval: 200, timeoutMsg: 'Savings max chip stayed disabled' }
      );
    await waitForChip();
    try {
      await clickInPage('savings-modal-amount-max');
    } catch (error) {
      if (!chromeWasJustRestored() && !isDevtoolsDisconnect(error)) throw error;
      await this.restoreDialogIfNeeded();
      await waitForChip();
      await clickInPage('savings-modal-amount-max');
    }
    let value = '';
    await browser
      .waitUntil(
        async () => {
          value = await browser.execute(() => {
            const field = document.querySelector('[data-testid="savings-modal-amount-input"]');
            return field instanceof HTMLInputElement ? field.value : '';
          });
          return parseFloat(value.replace(/,/g, '')) > 0;
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Max filled "${value}"`);
      });
    return parseFloat(value.replace(/,/g, ''));
  }

  async fillAmount(amount: string) {
    this.stagedAmount = amount;
    if (!(await this.dialogReady()) && chromeWasJustRestored()) await this.restoreDialogIfNeeded();
    let set = await this.writeAmount(amount);
    if (!set && chromeWasJustRestored()) {
      await this.restoreDialogIfNeeded();
      set = await this.writeAmount(amount);
    }
    if (!set) throw new Error('No savings amount field');
  }

  private async writeAmount(amount: string) {
    return browser.execute((next: string) => {
      const field = document.querySelector('[data-testid="savings-modal-amount-input"]');
      if (!(field instanceof HTMLInputElement)) return false;
      const tracker = (
        field as HTMLInputElement & { _valueTracker?: { setValue: (current: string) => void } }
      )._valueTracker;
      tracker?.setValue('__');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, next);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, amount);
  }

  /** The entry Review stays disabled and the dialog shows the simulation reason. */
  async expectReviewBlocked(message: string) {
    let page = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute((expected: string) => {
            const text = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim();
            const reviewDisabled = [...document.querySelectorAll('button')].some(el => {
              if (!(el instanceof HTMLButtonElement) || !el.disabled) return false;
              return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Review';
            });
            return { text: text.slice(0, 400), blocked: text.includes(expected) && reviewDisabled };
          }, message);
          page = state.text;
          return state.blocked;
        },
        { timeout: 60_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Review was not blocked. Page was "${page}"`);
      });
  }

  async clickReview() {
    await browser.waitUntil(
      async () => {
        if (await this.reviewEnabled()) return true;
        if (chromeWasJustRestored()) await this.restoreDialogIfNeeded();
        return false;
      },
      { timeout: 60_000, interval: 200, timeoutMsg: 'Review stayed disabled' }
    );
    await this.clickLabel('Review');
  }

  /** Confirm stays disabled, with its loader, while a screening verdict is still pending. */
  async expectConfirmHeld() {
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => {
            const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(
              el => el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
            );
            const review = dialogs.find(dialog => (dialog.textContent ?? '').includes('Review supply'));
            const button = [...(review?.querySelectorAll('button') ?? [])].find(el => {
              const label = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
              return label === 'Confirm' || label.endsWith('Confirm');
            });
            // The loader is an svg, so it is not an HTMLElement.
            const loader =
              button instanceof HTMLButtonElement && button.querySelector('[data-testid="loader"]');
            const held = button instanceof HTMLButtonElement && button.disabled && !!loader;
            return { held };
          });
          detail = state.held ? '' : 'the review Confirm was not disabled with its loader';
          return state.held;
        },
        { timeout: 60_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Confirm was not held for screening (${detail})`);
      });
  }

  async clickConfirm() {
    await browser.waitUntil(
      async () => {
        const confirm = await this.confirmButton();
        if (confirm.enabled) return true;
        // A drop closes the review screen. Reopen the entry dialog and review once.
        if (!confirm.found) await this.replayReviewAfterDrop();
        return false;
      },
      { timeout: 60_000, interval: 500, timeoutMsg: 'Confirm stayed disabled' }
    );
    await this.clickLabel('Confirm');
  }

  async reviewAndConfirm({ waitForSuccess = true } = {}) {
    await this.clickReview();
    await this.clickConfirm();
    // A Safe queues the transaction. The toast arrives only after this process executes it.
    if (waitForSuccess) await this.expectSuccess();
  }

  async expectSuccess() {
    let toast = '';
    await browser
      .waitUntil(
        async () => {
          toast = await browser.execute(() =>
            [...document.querySelectorAll('[data-testid="transaction-success-toast"]')]
              .map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
              .join('\n')
          );
          return toast.length > 0;
        },
        { timeout: 90_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`No success toast. Toast was "${toast}"`);
      });
    await browser.execute(() => {
      const button = document.querySelector('button[aria-label="Close notification"]');
      if (button instanceof HTMLElement) button.click();
    });
    await browser.waitUntil(
      async () =>
        !(await browser.execute(
          () => document.querySelector('[data-testid="transaction-success-toast"]') instanceof HTMLElement
        )),
      { timeout: 10_000, interval: 200, timeoutMsg: 'Success toast stayed open' }
    );
  }

  /** Chart and transactions list. A drop reloads the savings URL, geo override included. */
  async expectReadOnlyShell() {
    await this.waitForSavings(
      async () =>
        (await this.present('savings-detail-chart')) && (await this.present('savings-transactions')),
      'Savings chart or transactions did not appear'
    );
  }

  async expectPositionCard() {
    await this.waitForSavings(
      async () => this.present('savings-position-card'),
      'Savings position card did not appear'
    );
  }

  async expectReviewDisabled() {
    await this.waitForReview(false);
  }

  async expectReviewEnabled() {
    await this.waitForReview(true);
  }

  async expectAmountError(message: string) {
    let shown = '';
    try {
      await browser.waitUntil(
        async () => {
          shown = await this.amountErrorText();
          if (shown.includes(message)) return true;
          if (chromeWasJustRestored()) await this.restoreDialogIfNeeded();
          return false;
        },
        { timeout: 15_000, interval: 200 }
      );
    } catch {
      throw new Error(`Amount error was "${shown}"`);
    }
  }

  async expectNoAmountError() {
    let shown = '';
    try {
      await browser.waitUntil(
        async () => {
          shown = await this.amountErrorText();
          if (shown.length === 0) return true;
          if (chromeWasJustRestored()) await this.restoreDialogIfNeeded();
          return false;
        },
        { timeout: 15_000, interval: 200 }
      );
    } catch {
      throw new Error(`Amount error stayed "${shown}"`);
    }
  }

  async expectSupplyRow() {
    try {
      await browser.waitUntil(
        async () => {
          if (await this.present('savings-modal-row-Supply')) return true;
          if (chromeWasJustRestored()) await this.restoreDialogIfNeeded();
          return false;
        },
        { timeout: 15_000, interval: 200 }
      );
    } catch {
      throw new Error('Supply row did not appear');
    }
  }

  private async waitForSavings(ready: () => Promise<boolean>, failure: string) {
    const target = this.savingsUrl();
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            if (!url.includes('/earn/savings')) {
              await visit(target);
              detail = url;
              return false;
            }
            if (await ready()) return true;
            detail = url;
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (isDevtoolsDisconnect(error)) {
              try {
                await visit(target);
              } catch (retry) {
                detail = retry instanceof Error ? retry.message : detail;
              }
            }
            return false;
          }
        },
        { timeout: 30_000, interval: 500 }
      );
    } catch {
      throw new Error(`${failure} (${detail})`);
    }
  }

  private savingsUrl() {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    return new URL('/earn/savings?geo_module_savings=true', base).href;
  }

  private async waitForReview(enabled: boolean) {
    let detail = 'Review was missing';
    try {
      await browser.waitUntil(
        async () => {
          const review = await this.reviewButton();
          detail = review.found ? `enabled=${review.enabled}` : 'Review was missing';
          if (review.found && review.enabled === enabled) return true;
          if (chromeWasJustRestored()) await this.restoreDialogIfNeeded();
          return false;
        },
        { timeout: enabled ? 60_000 : 15_000, interval: 200 }
      );
    } catch {
      throw new Error(enabled ? `Review stayed disabled (${detail})` : `Review was not disabled (${detail})`);
    }
  }

  private noteDialog(kind: 'supply' | 'withdraw') {
    this.dialogKind = kind;
    if (this.reopening) return;
    this.stagedAmount = null;
    this.stagedOrigin = null;
  }

  private async dialogReady() {
    return browser.execute(() =>
      [...document.querySelectorAll('[role="dialog"]')].some(
        el => el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
      )
    );
  }

  /** The new session has the savings page and an empty dialog. Put the entered flow back. */
  private async restoreDialogIfNeeded() {
    if (this.restoring || this.reopening) return;
    if (await this.dialogReady()) return;
    if (!chromeWasJustRestored() || !this.dialogKind) return;
    const amount = this.stagedAmount;
    const origin = this.stagedOrigin;
    this.restoring = true;
    this.reopening = true;
    try {
      if (this.dialogKind === 'supply') await this.openSupplyModal();
      else await this.openWithdrawModal();
      if (origin && origin !== 'USDS') await this.applyOrigin(origin);
      if (amount != null) await this.writeAmount(amount);
    } finally {
      this.reopening = false;
      this.restoring = false;
      this.stagedAmount = amount;
      this.stagedOrigin = origin;
    }
  }

  /** One review click per restored session. The confirm button is not on the entry screen. */
  private async replayReviewAfterDrop() {
    if (!chromeWasJustRestored()) {
      this.replayedAfterDrop = false;
      return;
    }
    if (this.replayedAfterDrop) return;
    this.replayedAfterDrop = true;
    await this.restoreDialogIfNeeded();
    await this.clickReview();
  }

  private async reviewEnabled() {
    const review = await this.reviewButton();
    return review.enabled;
  }

  private async reviewButton() {
    return browser.execute(() => {
      const open = [...document.querySelectorAll('[role="dialog"]')].find(
        el => el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
      );
      const button = [...(open?.querySelectorAll('button') ?? [])].find(
        el => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Review'
      );
      if (!(button instanceof HTMLButtonElement)) return { found: false, enabled: false };
      return { found: true, enabled: !button.disabled };
    });
  }

  private async confirmButton() {
    return browser.execute(() => {
      const button = [...document.querySelectorAll('button')].find(el => {
        if (!(el instanceof HTMLButtonElement)) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Confirm';
      });
      if (!(button instanceof HTMLButtonElement)) return { found: false, enabled: false };
      return { found: true, enabled: !button.disabled };
    });
  }

  private async amountErrorText() {
    return browser.execute(() =>
      (document.querySelector('[data-testid="savings-modal-amount-error"]')?.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim()
    );
  }

  private async originShown(symbol: Origin) {
    return (await this.text('savings-origin-select')).includes(symbol);
  }

  private async clickLabel(label: string) {
    try {
      await clickVisibleButton(label, { enabled: true });
    } catch (error) {
      if (!chromeWasJustRestored() && !isDevtoolsDisconnect(error)) throw error;
      await this.restoreDialogIfNeeded();
      if (label === 'Confirm') await this.clickReview();
      await clickVisibleButton(label, { enabled: true });
    }
  }

  private async present(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
  }

  private async text(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    }, testId);
  }

  private async shellPresent() {
    return (await this.present('savings-supply-card')) || (await this.present('savings-position-card'));
  }

  private async waitForDialog(title: string) {
    let dialog = '';
    await browser
      .waitUntil(
        async () => {
          dialog = await browser.execute(() => {
            const open = [...document.querySelectorAll('[role="dialog"]')].filter(
              (el): el is HTMLElement =>
                el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
            );
            return open.map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim()).join('\n');
          });
          return dialog.includes(title);
        },
        { timeout: 30_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Dialog was "${dialog}"`);
      });
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
