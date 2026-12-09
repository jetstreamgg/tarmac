import { browser } from '@wdio/globals';
import { visit } from '../visit';

const clickInPage = async (selector: string) => {
  const clicked = await browser.execute((query: string) => {
    const el = document.querySelector(query);
    if (!(el instanceof HTMLElement)) return false;
    el.click();
    return true;
  }, selector);
  if (!clicked) throw new Error(`No element ${selector} to click`);
};

const clickVisibleButton = async (label: string) => {
  const clicked = await browser.execute((name: string) => {
    const matches = [...document.querySelectorAll('button')].filter(el => {
      if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
      return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === name;
    });
    const button = matches.find(el => el.getClientRects().length > 0) ?? matches[0];
    if (!(button instanceof HTMLElement)) return false;
    button.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`No visible button "${label}"`);
};

/** The connect control and the terms / blocked states, on the home page. */
export class WalletGatePage {
  async open() {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(new URL('/', base).href);
    await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
  }

  /**
   * Connect, require the terms modal, and accept it. Agree stays disabled
   * until the checkbox is ticked, then the modal closes with the wallet connected.
   */
  async connectExpectingTerms() {
    await this.clickConnect();
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          detail = await browser.execute(() => {
            const modal = document.querySelector('[data-testid="terms-modal"]');
            if (!(modal instanceof HTMLElement) || modal.getClientRects().length === 0) return 'closed';
            const agree = [...modal.querySelectorAll('button')].find(
              el => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Agree and continue'
            );
            if (!(agree instanceof HTMLButtonElement)) return 'no-agree';
            return agree.disabled ? 'gated' : 'open';
          });
          return detail === 'gated';
        },
        { timeout: 90_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Terms did not gate Agree (${detail})`);
      });

    await clickInPage('[data-testid="terms-modal"] [role="checkbox"]');
    let agreed = false;
    await browser
      .waitUntil(
        async () => {
          agreed = await browser.execute(() => {
            const matches = [...document.querySelectorAll('[data-testid="terms-modal"] button')].filter(
              el => {
                if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
                return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Agree and continue';
              }
            );
            const button = matches.find(el => el.getClientRects().length > 0) ?? matches[0];
            if (!(button instanceof HTMLElement)) return false;
            button.click();
            return true;
          });
          return agreed;
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error('Agree and continue stayed disabled');
      });

    await browser.waitUntil(async () => !(await this.termsOpen()) && /0x/.test(await this.chipText()), {
      timeout: 30_000,
      interval: 200,
      timeoutMsg: 'Accepting terms did not dismiss the modal'
    });
  }

  async connectAndAccept() {
    let sawTerms = false;
    await browser.waitUntil(
      async () => {
        if (await this.termsOpen()) {
          sawTerms = true;
          try {
            await clickInPage('[data-testid="terms-modal"] [role="checkbox"]');
            await clickVisibleButton('Agree and continue');
          } catch {
            return false;
          }
        } else if (!/0x/.test(await this.chipText())) {
          try {
            await clickVisibleButton('Connect Batch Mock Wallet');
          } catch {
            return false;
          }
        }
        return sawTerms && /0x/.test(await this.chipText());
      },
      { timeout: 90_000, interval: 500, timeoutMsg: 'The terms modal did not open before connect' }
    );
  }

  async clickConnect() {
    await browser.waitUntil(
      async () => {
        try {
          await clickVisibleButton('Connect Batch Mock Wallet');
          return true;
        } catch {
          return false;
        }
      },
      { timeout: 90_000, interval: 500, timeoutMsg: 'Connect Batch Mock Wallet did not appear' }
    );
  }

  async expectBlockedWithoutTerms() {
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => ({
            blocked: (document.body?.innerText ?? '').includes('Wallet blocked'),
            terms: document.querySelectorAll('[data-testid="terms-modal"]').length
          }));
          detail = `blocked=${state.blocked} terms=${state.terms}`;
          return state.blocked && state.terms === 0;
        },
        { timeout: 30_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`A screened-out wallet did not stay blocked (${detail})`);
      });
  }

  private async termsOpen() {
    return browser.execute(
      () => document.querySelector('[data-testid="terms-modal"]') instanceof HTMLElement
    );
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
