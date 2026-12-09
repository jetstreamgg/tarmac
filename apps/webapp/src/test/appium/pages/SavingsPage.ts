import { browser, $ } from '@wdio/globals';
import { resetRpcShim } from '../pageRpc';
import { visit } from '../visit';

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

type Origin = 'USDS' | 'USDC';

/** Chrome on a phone, for /earn/savings. Selectors stay here. */
export class SavingsPage {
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
    await browser.waitUntil(async () => this.shellPresent(), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: `Savings card did not appear on ${chainName}`
    });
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
    await browser.waitUntil(async () => this.present('savings-position-withdraw'), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Withdraw action did not appear'
    });
    await clickInPage('savings-position-withdraw');
    await this.waitForDialog('Withdraw from Sky Savings');
  }

  async selectOrigin(symbol: Origin) {
    // The closed trigger's typeahead selects the other token. A scripted click
    // never reaches Radix's pointerup selection.
    const typed = await browser.execute((next: string) => {
      const trigger = document.querySelector('[data-testid="savings-origin-select"]');
      if (!(trigger instanceof HTMLElement)) return false;
      if ((trigger.textContent ?? '').includes(next)) return true;
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'U', bubbles: true, cancelable: true }));
      return true;
    }, symbol);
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

  async fillAmount(amount: string) {
    const set = await browser.execute((next: string) => {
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
    if (!set) throw new Error('No savings amount field');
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
      () =>
        browser.execute(() =>
          [...document.querySelectorAll('button')].some(el => {
            if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
            return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Review';
          })
        ),
      { timeout: 30_000, interval: 200, timeoutMsg: 'Review stayed disabled' }
    );
    await clickVisibleButton('Review', { enabled: true });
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
