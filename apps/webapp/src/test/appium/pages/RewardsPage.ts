import { browser, $ } from '@wdio/globals';
import { disableBundling } from '../bundling';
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

const reviewEnabled = () =>
  browser.execute(() =>
    [...document.querySelectorAll('button')].some(el => {
      if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
      return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Review';
    })
  );

/** Chrome on a phone, for /earn/rewards/:contract. Selectors stay here. */
export class RewardsPage {
  /** Sequential cases turn bundling off. A reload turns it back on. */
  private sequential = false;
  private stagedAmount: string | null = null;
  private contractAddress = '';
  /** One resubmit per restored session. */
  private replayedAfterDrop = false;
  /**
   * Rewards is mainnet-only. Switch before the first navigation, or a Base wallet
   * is sent to Earn. The navigation itself reloads the page and the mock wallet
   * reconnects after it, so connect again once the farm is on screen.
   */
  async gotoConnected(contractAddress: string) {
    this.contractAddress = contractAddress;
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    await this.open(contractAddress);
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    const url = (await browser.getUrl()).toLowerCase();
    if (!url.includes(`/earn/rewards/${contractAddress.toLowerCase()}`)) await this.open(contractAddress);
  }

  async open(contractAddress: string) {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    // Playwright fulfills geo-config with rewards enabled. The device browser
    // hits the real lookup, and a restrictive answer redirects this URL away.
    // The visit before this one lands on "/" and forwards to Earn; on Safari
    // that forward can replace a rewards navigation that is already in flight.
    const target = new URL(`/earn/rewards/${contractAddress}?geo_module_rewards=true`, base).href;
    const path = `/earn/rewards/${contractAddress.toLowerCase()}`;
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = (await browser.getUrl()).toLowerCase();
            if (!url.includes(path)) {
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
      throw new Error(`Rewards page did not appear (${detail})`);
    }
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

  async expectReadOnlyShell() {
    await browser.waitUntil(
      async () =>
        (await this.present('rewards-detail-chart')) && (await this.present('rewards-transactions')),
      { timeout: 30_000, interval: 500, timeoutMsg: 'Rewards chart or transactions did not appear' }
    );
  }

  async openSupplyModal(displayName = 'SPK Rewards') {
    await browser.waitUntil(
      async () =>
        (await this.present('rewards-position-supply')) || (await this.present('rewards-supply-cta')),
      { timeout: 30_000, interval: 500, timeoutMsg: 'Supply action did not appear' }
    );
    const clicked = await browser.execute(() => {
      const el = document.querySelector(
        '[data-testid="rewards-position-supply"], [data-testid="rewards-supply-cta"]'
      );
      if (!(el instanceof HTMLElement)) return false;
      el.click();
      return true;
    });
    if (!clicked) throw new Error('No supply action to click');
    await this.waitForDialog(`Supply to ${displayName}`);
  }

  async openWithdrawModal(displayName = 'SPK Rewards') {
    await browser.waitUntil(async () => this.present('rewards-position-withdraw'), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Withdraw action did not appear'
    });
    await clickInPage('rewards-position-withdraw');
    await this.waitForDialog(`Withdraw from ${displayName}`);
  }

  async fillAmount(amount: string) {
    if (this.sequential) this.stagedAmount = amount;
    const write = () =>
      browser.execute((next: string) => {
        const field = document.querySelector('[data-testid="rewards-modal-amount-input"]');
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
    let set = false;
    try {
      set = await write();
    } catch (error) {
      if (!isDevtoolsDisconnect(error)) throw error;
    }
    if (!set && this.sequential) {
      await this.restoreDialogIfNeeded();
      set = await write();
    }
    if (!set) throw new Error('No rewards amount field');
  }

  async expectReviewDisabled() {
    await browser.waitUntil(
      async () => {
        const state = await this.reviewButton();
        return state === 'disabled';
      },
      { timeout: 15_000, interval: 200, timeoutMsg: 'Review was not disabled' }
    );
  }

  async expectAmountError(message: string | null) {
    let shown = '';
    await browser
      .waitUntil(
        async () => {
          shown = await browser.execute(() => {
            const el = document.querySelector('[data-testid="rewards-modal-amount-error"]');
            return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
          });
          return message === null ? shown === '' : shown === message;
        },
        { timeout: 30_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(message === null ? `Amount error stayed "${shown}"` : `Amount error was "${shown}"`);
      });
  }

  async expectSupplyRow() {
    await browser.waitUntil(async () => this.present('rewards-modal-row-Supply'), {
      timeout: 15_000,
      interval: 200,
      timeoutMsg: 'Supply row did not appear'
    });
  }

  async expectReviewEnabled() {
    await browser.waitUntil(reviewEnabled, {
      timeout: 60_000,
      interval: 200,
      timeoutMsg: 'Review stayed disabled'
    });
  }

  /** The 100% chip. It writes 0 until the wallet balance has loaded, so keep clicking. */
  async fillMax() {
    let value = '';
    await browser
      .waitUntil(
        async () => {
          try {
            await clickInPage('rewards-modal-amount-max');
          } catch {
            return false;
          }
          value = await this.amountValue();
          return Number.parseFloat(value) > 0;
        },
        { timeout: 30_000, interval: 300 }
      )
      .catch(() => {
        throw new Error(`Max left the amount at "${value}"`);
      });
  }

  async expectPosition() {
    await browser.waitUntil(async () => this.present('rewards-position-card'), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Rewards position did not appear'
    });
  }

  async reviewAndConfirm() {
    await this.expectReviewEnabled();
    await clickVisibleButton('Review', { enabled: true });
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
    await clickVisibleButton('Confirm', { enabled: true });
    await this.expectSuccess();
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

  /** Bundled transactions are the default. Sequential cases turn them off, and a reload does too. */
  async beginSequential() {
    this.sequential = true;
    await this.prepareSequential();
  }

  async positionAmount() {
    await browser.waitUntil(
      async () => (await this.present('rewards-position-card')) || (await this.present('rewards-supply-cta')),
      { timeout: 15_000, interval: 200, timeoutMsg: 'Rewards position did not settle' }
    );
    const card = await browser
      .waitUntil(async () => this.present('rewards-position-card'), { timeout: 5_000, interval: 200 })
      .then(() => true)
      .catch(() => false);
    if (!card) return 0;
    const text = await browser.execute(() => {
      const el = document.querySelector('[data-testid="rewards-position-card"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
    return parseFloat(text.replace(/,/g, '').match(/(\d+(\.\d+)?)/)?.[1] ?? '0');
  }

  async expectPositionDelta(before: number, delta: number) {
    let got = Number.NaN;
    await browser
      .waitUntil(
        async () => {
          try {
            if (!this.onRewardsUrl(await browser.getUrl())) await this.open(this.contractAddress);
            if (!/0x/.test(await this.chipText())) await this.connect();
            got = (await this.positionAmount()) - before;
            return Math.abs(got - delta) < 0.5;
          } catch (error) {
            if (!isDevtoolsDisconnect(error)) throw error;
            return false;
          }
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Rewards position grew by ${Number.isNaN(got) ? 'nothing' : got}, expected ${delta}`);
      });
  }

  async reviewAndConfirmSequential() {
    if (!(await this.dialogReady())) await this.prepareSequential();
    await this.clickReview();
    await this.clickConfirm();
  }

  async expectApproveStep() {
    await browser.waitUntil(
      async () => {
        if (await this.dialogIncludes('Approve')) return true;
        if (chromeWasJustRestored()) {
          await this.replayReviewAfterDrop();
          await this.clickConfirm();
        }
        return false;
      },
      { timeout: 60_000, interval: 500, timeoutMsg: 'Approve step did not appear' }
    );
  }

  async expectFlowCompleted() {
    await browser.waitUntil(
      async () => {
        if (chromeWasJustRestored()) {
          await this.replayReviewAfterDrop();
          await this.clickConfirm();
          return false;
        }
        return !(await this.dialogReady());
      },
      { timeout: 90_000, interval: 500, timeoutMsg: 'Rewards dialog stayed open' }
    );
  }

  async expectRejectedStep() {
    await browser.waitUntil(
      async () => {
        if (await this.rejectedStep()) return true;
        if (chromeWasJustRestored()) {
          await this.replayReviewAfterDrop();
          await this.clickConfirm();
        }
        return false;
      },
      { timeout: 60_000, interval: 500, timeoutMsg: 'Try again was not offered' }
    );
  }

  async closeTransactionModal() {
    try {
      if (!(await this.dialogReady())) {
        this.stagedAmount = null;
        return;
      }
      await clickInPage('transaction-modal-close');
    } catch (error) {
      if (!chromeWasJustRestored() && !isDevtoolsDisconnect(error)) throw error;
    }
    await browser.waitUntil(async () => !(await this.dialogReady()), {
      timeout: 15_000,
      interval: 200,
      timeoutMsg: 'Rewards dialog stayed open'
    });
    this.stagedAmount = null;
  }

  private async prepareSequential() {
    if (!this.sequential) return;
    if (!this.onRewardsUrl(await browser.getUrl())) await this.open(this.contractAddress);
    if (!/0x/.test(await this.chipText())) await this.connect();
    await this.switchChain('Tenderly Mainnet');
    await disableBundling();
  }

  private async restoreDialogIfNeeded() {
    if (!(this.sequential && this.stagedAmount)) return;
    if (await this.dialogReady()) return;
    if (!chromeWasJustRestored()) return;
    const amount = this.stagedAmount;
    await this.prepareSequential();
    await this.openSupplyModal();
    this.stagedAmount = amount;
    const set = await browser.execute((next: string) => {
      const field = document.querySelector('[data-testid="rewards-modal-amount-input"]');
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
    if (!set) throw new Error('No rewards amount field');
  }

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

  private async clickReview() {
    await browser.waitUntil(
      async () => {
        if ((await this.reviewButton()) === 'enabled') return true;
        if (chromeWasJustRestored()) await this.restoreDialogIfNeeded();
        return false;
      },
      { timeout: 60_000, interval: 500, timeoutMsg: 'Review stayed disabled' }
    );
    await clickVisibleButton('Review', { enabled: true });
  }

  private async clickConfirm() {
    await browser.waitUntil(
      async () => {
        const enabled = await browser.execute(() =>
          [...document.querySelectorAll('button')].some(el => {
            if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
            return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Confirm';
          })
        );
        if (enabled) return true;
        if (chromeWasJustRestored()) await this.replayReviewAfterDrop();
        return false;
      },
      { timeout: 60_000, interval: 500, timeoutMsg: 'Confirm stayed disabled' }
    );
    await clickVisibleButton('Confirm', { enabled: true });
  }

  private onRewardsUrl(url: string) {
    return url.toLowerCase().includes(`/earn/rewards/${this.contractAddress.toLowerCase()}`);
  }

  private async dialogReady() {
    return browser.execute(() =>
      [...document.querySelectorAll('[role="dialog"]')].some(
        el => el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
      )
    );
  }

  private async dialogIncludes(text: string) {
    return browser.execute((needle: string) => {
      const open = [...document.querySelectorAll('[role="dialog"]')].filter(
        (el): el is HTMLElement => el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
      );
      return open.some(el => (el.textContent ?? '').includes(needle));
    }, text);
  }

  private async rejectedStep() {
    return browser.execute(() => {
      const tryAgain = [...document.querySelectorAll('button')].some(el => {
        if (!(el instanceof HTMLButtonElement)) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Try again';
      });
      const back = document.querySelector('[data-testid="transaction-modal-back"]');
      return tryAgain && back instanceof HTMLButtonElement && back.disabled;
    });
  }

  private async amountValue() {
    return browser.execute(() => {
      const field = document.querySelector('[data-testid="rewards-modal-amount-input"]');
      return field instanceof HTMLInputElement ? field.value : '';
    });
  }

  private async reviewButton(): Promise<'enabled' | 'disabled' | 'missing'> {
    return browser.execute(() => {
      const review = [...document.querySelectorAll('button')].find(el => {
        if (!(el instanceof HTMLButtonElement)) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Review';
      });
      if (!(review instanceof HTMLButtonElement)) return 'missing';
      return review.disabled ? 'disabled' : 'enabled';
    });
  }

  private async present(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
  }

  private async shellPresent() {
    return (
      (await this.present('rewards-detail-chart')) ||
      (await this.present('rewards-supply-card')) ||
      (await this.present('rewards-position-card'))
    );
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
