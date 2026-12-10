import { browser, $ } from '@wdio/globals';
import { resetRpcShim } from '../pageRpc';
import { isDevtoolsDisconnect, visit } from '../visit';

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

/** Chrome on a phone, for /convert. Selectors stay here. */
export class ConvertPage {
  /**
   * `search` is the convert query, such as `source_token=USDS`. The direction
   * is read from that query on every render, so a recovered Chrome session has
   * to load this same URL again. A drop returns here instead of the bare page.
   */
  async open(search = '') {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    // The account claim lands on "/" and the app forwards that to Earn. On the
    // emulator that forward can replace a convert navigation already in flight,
    // and Chrome can drop DevTools while the page loads. Either one leaves this
    // wait looking at the wrong document, so keep navigating until the card is up.
    const target = new URL(search ? `/convert?${search}` : '/convert', base).href;
    const onTarget = (url: string) => url.includes('/convert') && (!search || url.includes(search));
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            if (!onTarget(url)) {
              await visit(target);
              detail = url;
              return false;
            }
            await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
            const shown = await browser.execute(() => {
              const page = document.querySelector('[data-testid="convert-page"]');
              const card = document.querySelector('[data-testid="convert-card"]');
              return page instanceof HTMLElement && card instanceof HTMLElement;
            });
            if (shown) return true;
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
      throw new Error(`Convert page did not appear (${detail})`);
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

  /** Stays on the Tenderly fork where this PSM conversion runs. The claimed pool account is already funded. */
  async gotoConnected(chainName = 'Tenderly Base') {
    await this.open();
    await resetRpcShim();
    await this.connect();
    await this.switchChain(chainName);
    const label = chainName.replace(/^Tenderly /, '');
    let network = '';
    await browser
      .waitUntil(
        async () => {
          network = await this.text('convert-network');
          return network.includes(label);
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Convert network was "${network}"`);
      });
    await this.expectBalancesLoaded();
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

  async text(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    }, testId);
  }

  async tag(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`)?.tagName ?? '',
      testId
    );
  }

  async fieldValue(testId: string) {
    return browser.execute((id: string) => {
      const field = document.querySelector(`[data-testid="${id}"]`);
      return field instanceof HTMLInputElement ? field.value : '';
    }, testId);
  }

  async controlDisabled(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el instanceof HTMLButtonElement && el.disabled;
    }, testId);
  }

  async present(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
  }

  async heading() {
    return browser.execute(() => {
      const root = document.querySelector('[data-testid="convert-page"]');
      const el = root?.querySelector('h1, h2');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }

  async expectBalancesLoaded() {
    let from = '';
    await browser
      .waitUntil(
        async () => {
          from = await this.text('convert-from-balance');
          const match = from.match(/Balance: ([\d,.]+)/);
          return match ? parseFloat(match[1].replace(/,/g, '')) > 0 : false;
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`From balance was "${from}"`);
      });
    let to = '';
    await browser
      .waitUntil(
        async () => {
          to = await this.text('convert-to-balance');
          return /Balance: [\d,.]+/.test(to);
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`To balance was "${to}"`);
      });
  }

  async fillFromAmount(amount: string) {
    const set = await browser.execute((next: string) => {
      const field = document.querySelector('[data-testid="convert-from-amount"]');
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
    if (!set) throw new Error('No convert amount field');
  }

  async click(testId: string) {
    await clickInPage(testId);
  }

  /** Review stays disabled until the typed amount has settled. */
  async review() {
    await browser.waitUntil(async () => !(await this.controlDisabled('convert-review-cta')), {
      timeout: 30_000,
      interval: 200,
      timeoutMsg: 'Review stayed disabled'
    });
    await clickInPage('convert-review-cta');
    await browser.waitUntil(async () => this.present('convert-modal-review'), {
      timeout: 30_000,
      interval: 200,
      timeoutMsg: 'Review conversion did not open'
    });
  }

  async confirm() {
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => {
            const buttons = [...document.querySelectorAll('button')].filter(
              el => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Confirm'
            );
            const alerts = [...document.querySelectorAll('[role="alert"]')]
              .map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
              .filter(Boolean)
              .slice(0, 2);
            return {
              enabled: buttons.some(el => el instanceof HTMLButtonElement && !el.disabled),
              alerts
            };
          });
          if (state.enabled) return true;
          detail = state.alerts.join(' | ');
          return false;
        },
        { timeout: 60_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(detail ? `Confirm stayed disabled (${detail})` : 'Confirm stayed disabled');
      });
    // The step list only exists while the modal is open, and a confirmed
    // transaction closes it before the next command. Watch from the click.
    const clicked = await browser.execute(() => {
      const page = window as Window & { __convertSteps?: string; __convertStepsObserver?: MutationObserver };
      const read = () => {
        const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(
          (el): el is HTMLElement => el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
        );
        for (const dialog of dialogs) {
          const convert = [...dialog.querySelectorAll('li')].find(el =>
            (el.textContent ?? '').includes('Convert')
          );
          const row = (convert?.textContent ?? '').replace(/\s+/g, '');
          const text = dialog.textContent ?? '';
          if (text.includes('Approve') && row.includes('USDC') && row.includes('USDS')) {
            page.__convertSteps = text.replace(/\s+/g, ' ').trim();
          }
        }
      };
      page.__convertSteps = '';
      page.__convertStepsObserver?.disconnect();
      const observer = new MutationObserver(read);
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      page.__convertStepsObserver = observer;

      const button = [...document.querySelectorAll('button')].find(el => {
        if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Confirm';
      });
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      read();
      return true;
    });
    if (!clicked) throw new Error('No visible button "Confirm"');
  }

  async reviewAndConfirm() {
    await this.review();
    await this.confirm();
  }

  async expectApproveAndConvertSteps() {
    let dialog = '';
    await browser
      .waitUntil(
        async () => {
          dialog = await browser.execute(
            () => (window as Window & { __convertSteps?: string }).__convertSteps ?? ''
          );
          return dialog.includes('Approve') && dialog.includes('USDC') && dialog.includes('USDS');
        },
        { timeout: 60_000, interval: 100 }
      )
      .catch(() => {
        throw new Error(`Transaction steps were "${dialog}"`);
      });
  }

  async expectSuccess(title?: string) {
    let toast = '';
    await browser
      .waitUntil(
        async () => {
          toast = await browser.execute(() =>
            [...document.querySelectorAll('[data-testid="transaction-success-toast"]')]
              .map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
              .join('\n')
          );
          return title ? toast.includes(title) : toast.length > 0;
        },
        { timeout: 90_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(title ? `No success toast "${title}". Toast was "${toast}"` : 'No success toast');
      });
    await browser.execute(() => {
      const button = document.querySelector('button[aria-label="Close notification"]');
      if (button instanceof HTMLElement) button.click();
    });
  }

  async clickButton(label: string) {
    await clickVisibleButton(label);
  }

  /**
   * The last button of this name. The header arrow is named Back through its
   * aria-label, and the footer button says Back, so the footer is last.
   */
  async clickLastButton(label: string) {
    const result = await browser.execute((name: string) => {
      const labelOf = (el: Element) => {
        const aria = el.getAttribute('aria-label')?.replace(/\s+/g, ' ').trim();
        if (aria) return aria;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      };
      const matches = [...document.querySelectorAll('button')].filter(el => labelOf(el) === name);
      const button = matches.at(-1);
      if (!(button instanceof HTMLElement)) {
        const names = [...document.querySelectorAll('button')].map(labelOf).filter(Boolean).join(' | ');
        return names || '(none)';
      }
      button.click();
      return '';
    }, label);
    if (result) throw new Error(`No button "${label}". Buttons were "${result}"`);
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
