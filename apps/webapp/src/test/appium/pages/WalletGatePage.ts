import { browser } from '@wdio/globals';
import { isDevtoolsDisconnect, visit } from '../visit';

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

  /**
   * Connect the plain mock wallet. The terms `/check` is aborted, so the card
   * offers Retry and Disconnect rather than Agree. A dropped DevTools connection
   * reloads logged out, and the next poll connects again.
   */
  async expectTermsCheckFailure() {
    let detail = 'the error card did not open';
    try {
      await browser.waitUntil(
        async () => {
          try {
            await this.suppressNotice();
            const card = await this.termsCheckError();
            if (card) {
              const aborts = await browser.execute(() => window.__termsCheckAborts ?? 0);
              detail = `aborts ${aborts}`;
              return aborts >= 1;
            }
            if (await this.connectVisible('Connect Mock Wallet')) {
              await clickVisibleButton('Connect Mock Wallet');
            }
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (
              !isDevtoolsDisconnect(error) &&
              !(error instanceof Error && error.message.startsWith('No visible'))
            ) {
              throw error;
            }
            try {
              await visit(this.home());
            } catch (retry) {
              detail = retry instanceof Error ? retry.message : detail;
            }
            return false;
          }
        },
        { timeout: 45_000, interval: 500 }
      );
    } catch {
      throw new Error(`Terms check failure did not surface (${detail})`);
    }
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

  private home() {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    return new URL('/', base).href;
  }

  private async suppressNotice() {
    await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
  }

  /** The error card, scoped to the terms dialog. Agree is a different card. */
  private async termsCheckError() {
    return browser.execute(() => {
      const modal = document.querySelector('[data-testid="terms-modal"]');
      if (!(modal instanceof HTMLElement) || modal.getClientRects().length === 0) return false;
      const text = (modal.textContent ?? '').replace(/\s+/g, ' ');
      const labels = [...modal.querySelectorAll('button')].map(el =>
        (el.textContent ?? '').replace(/\s+/g, ' ').trim()
      );
      return (
        text.includes('Something went wrong') &&
        /verify your terms acceptance/i.test(text) &&
        labels.includes('Retry') &&
        labels.includes('Disconnect Wallet')
      );
    });
  }

  private async connectVisible(label: string) {
    return browser.execute((name: string) => {
      return [...document.querySelectorAll('button')].some(el => {
        if (!(el instanceof HTMLButtonElement) || el.getClientRects().length === 0) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === name;
      });
    }, label);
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
