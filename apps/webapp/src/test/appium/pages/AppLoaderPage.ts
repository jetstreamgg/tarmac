import { browser } from '@wdio/globals';
import { APPIUM_TEST_ACCOUNT_KEY } from '../../e2e/utils/testWallets';
import { visit } from '../visit';

const PLAYED_KEY = 'appLoader:v1:played';
const DECISION_PREFIX = 'portfolioDecision:v1:';
const LAST_KEY = 'portfolioDecision:v1:$last';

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

type CachedDecision = { outcome: string; tab: string; updatedAt: number };

/** First-visit loader and the cached portfolio decision, on the device. */
export class AppLoaderPage {
  /**
   * The next load connects this address. The mock wallet reads it from
   * sessionStorage, because a device browser has no page-world init script.
   */
  async useEmptyWallet(address: string) {
    await browser.execute(
      (key: string, account: string) => {
        sessionStorage.setItem(key, account);
      },
      APPIUM_TEST_ACCOUNT_KEY,
      address
    );
  }

  async open(path: '/' | '/portfolio') {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(new URL(path, base).href);
  }

  /** The app has booted (and wiped storage) once the connect control is on screen. */
  async waitForConnectButton() {
    await browser.waitUntil(
      async () => {
        const ready = await browser.execute(() =>
          [...document.querySelectorAll('button')].some(el => {
            if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
            if ((el.textContent ?? '').replace(/\s+/g, ' ').trim() !== 'Connect Mock Wallet') return false;
            return el.getClientRects().length > 0;
          })
        );
        if (!ready) return false;
        await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
        return true;
      },
      { timeout: 90_000, interval: 250, timeoutMsg: 'Connect Mock Wallet did not appear' }
    );
  }

  /**
   * CI sets `disable-animations`, and Chrome reports that as reduced motion.
   * The loader stays down in that case. These covers are what the case is
   * checking, so the query is answered as if motion is allowed.
   */
  async allowMotion() {
    await browser.execute(() => {
      const native = window.matchMedia.bind(window);
      window.matchMedia = (query: string): MediaQueryList => {
        const list = native(query);
        if (!query.includes('prefers-reduced-motion')) return list;
        return new Proxy(list, {
          get(target, prop, receiver) {
            if (prop === 'matches') return false;
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          }
        });
      };
    });
  }

  async clickConnect() {
    await clickVisibleButton('Connect Mock Wallet');
  }

  /** Connects and waits until the chip shows an address. Skip-auth builds have no terms modal. */
  async connect() {
    await this.clickConnect();
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => {
            const terms = document.querySelector('[data-testid="terms-modal"]');
            if (terms instanceof HTMLElement) {
              const box = terms.querySelector('[role="checkbox"]');
              if (box instanceof HTMLElement) box.click();
            }
            const agree = [...document.querySelectorAll('button')].find(
              el => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Agree and continue'
            );
            if (
              terms instanceof HTMLElement &&
              agree instanceof HTMLElement &&
              !agree.hasAttribute('disabled')
            ) {
              agree.click();
            }
            const chip = document.querySelector('[data-testid="wallet-chip"]');
            return (chip?.textContent ?? '').replace(/\s+/g, ' ').trim();
          });
          detail = state || 'no wallet chip';
          return /0x/.test(state);
        },
        { timeout: 30_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Mock wallet did not connect (${detail})`);
      });
  }

  async expectNoLoader() {
    const count = await this.loaderCount();
    if (count !== 0) throw new Error(`App loader was showing (${count})`);
  }

  async expectLoaderVisible() {
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => ({
            count: document.querySelectorAll('[data-testid="app-loader"]').length,
            reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          }));
          detail = `count=${state.count} reducedMotion=${state.reduced}`;
          return state.count > 0;
        },
        { timeout: 5_000, interval: 100 }
      )
      .catch(() => {
        throw new Error(`App loader did not appear (${detail})`);
      });
  }

  async expectLoaderGone() {
    let count = -1;
    await browser
      .waitUntil(
        async () => {
          count = await this.loaderCount();
          return count === 0;
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`App loader stayed up (${count})`);
      });
  }

  async expectPath(pathname: '/earn' | '/portfolio') {
    let actual = '';
    await browser
      .waitUntil(
        async () => {
          actual = await browser.execute(() => location.pathname);
          return actual === pathname;
        },
        { timeout: 30_000, interval: 250 }
      )
      .catch(async () => {
        const detail = await browser.execute(() => {
          const keys = Object.keys(localStorage).filter(key => key.startsWith('portfolioDecision:'));
          return {
            keys,
            reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
            text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 280)
          };
        });
        throw new Error(
          `Expected ${pathname} but the page is ${actual || 'unknown'} (reducedMotion=${detail.reduced} decisions=${detail.keys.length} page="${detail.text}")`
        );
      });
  }

  async expectRevealClass() {
    const className = await this.pageClassName();
    if (!className.includes('animate-app-loader-content-reveal')) {
      throw new Error(`The page did not reveal (${className || 'no page-transition'})`);
    }
  }

  async expectNoRevealClass() {
    const className = await this.pageClassName();
    if (!className) throw new Error('The page transition box is missing');
    if (className.includes('animate-app-loader-content-reveal')) {
      throw new Error('A returning wallet played the loader reveal');
    }
  }

  async expectPlayed() {
    await browser.waitUntil(
      async () =>
        (await browser.execute((key: string) => localStorage.getItem(key) !== null, PLAYED_KEY)) === true,
      { timeout: 10_000, interval: 200, timeoutMsg: 'The loader did not record that it played' }
    );
  }

  async expectCachedDecision(expected: { outcome: string; tab: string }) {
    let actual = '';
    await browser
      .waitUntil(
        async () => {
          const decisions = await this.readDecisions();
          actual = JSON.stringify(decisions);
          return (
            decisions.length === 1 &&
            decisions[0].outcome === expected.outcome &&
            decisions[0].tab === expected.tab &&
            typeof decisions[0].updatedAt === 'number'
          );
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(async () => {
        const detail = await browser.execute((lastKey: string) => {
          const keys = Object.keys(localStorage);
          return {
            path: location.pathname,
            last: localStorage.getItem(lastKey),
            keys: keys.filter(key => key.startsWith('portfolioDecision:') || key.startsWith('appLoader:'))
          };
        }, LAST_KEY);
        throw new Error(
          `Cached decision was ${actual || 'unreadable'} (path=${detail.path} last=${detail.last ?? 'none'} keys=${detail.keys.join(',') || 'none'})`
        );
      });
  }

  async expectLastOutcome(outcome: string) {
    let actual = '';
    await browser
      .waitUntil(
        async () => {
          const last = await browser.execute((key: string) => {
            const raw = localStorage.getItem(key);
            if (!raw) return null;
            return JSON.parse(raw) as { outcome?: string };
          }, LAST_KEY);
          actual = JSON.stringify(last);
          return last?.outcome === outcome;
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Last portfolio decision was ${actual || 'missing'}`);
      });
  }

  /** After boot, before connect. The decision belongs to the account this load will connect. */
  async seedReturningWallet() {
    const seededAt = await browser.execute(
      (playedKey: string, prefix: string, accountKey: string) => {
        const account =
          (window as { __TEST_ACCOUNT__?: string }).__TEST_ACCOUNT__ || sessionStorage.getItem(accountKey);
        if (!account) return 0;
        localStorage.setItem(playedKey, String(Date.now()));
        const updatedAt = Date.now() - 60 * 60 * 1000;
        localStorage.setItem(
          `${prefix}${account.toLowerCase()}`,
          JSON.stringify({ outcome: 'none', tab: 'supplied', updatedAt })
        );
        return updatedAt;
      },
      PLAYED_KEY,
      DECISION_PREFIX,
      APPIUM_TEST_ACCOUNT_KEY
    );
    if (!seededAt) throw new Error('No test account to seed a returning wallet for');
    return seededAt;
  }

  /** The played flag only. This wallet still has no cached decision. */
  async markPlayed() {
    await browser.execute((playedKey: string) => {
      localStorage.setItem(playedKey, String(Date.now()));
    }, PLAYED_KEY);
  }

  async expectDecisionRewritten(seededAt: number) {
    let newest = 0;
    await browser
      .waitUntil(
        async () => {
          const decisions = await this.readDecisions();
          newest = Math.max(0, ...decisions.map(decision => decision.updatedAt));
          return newest > seededAt;
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`The cached decision was not rewritten (updatedAt=${newest})`);
      });
  }

  private async loaderCount() {
    return browser.execute(() => document.querySelectorAll('[data-testid="app-loader"]').length);
  }

  private async pageClassName() {
    return browser.execute(() => document.querySelector('.page-transition')?.className ?? '');
  }

  private async readDecisions(): Promise<CachedDecision[]> {
    return browser.execute((prefix: string) => {
      return Object.keys(localStorage)
        .filter(key => key.startsWith(prefix) && !key.endsWith('$last'))
        .map(key => JSON.parse(localStorage.getItem(key)!) as CachedDecision);
    }, DECISION_PREFIX);
  }
}
