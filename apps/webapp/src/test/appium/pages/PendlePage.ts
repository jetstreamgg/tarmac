import { browser, $ } from '@wdio/globals';
import {
  PT_SUSDS_EXPIRY_SEC,
  PT_SUSDS_MARKET_ADDRESS,
  PT_SUSDS_MODAL_NAME,
  PT_SUSDS_SLUG
} from '../../e2e/utils/pendleE2e';
import { shiftPageClock } from '../pendingStore';
import { resetRpcShim } from '../pageRpc';
import { isDevtoolsDisconnect, visit } from '../visit';

const GEO = 'geo_module_fixed=true';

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
  const clicked = await browser.execute((name: string) => {
    const matches = [...document.querySelectorAll('button')].filter(el => {
      if (!(el instanceof HTMLButtonElement)) return false;
      return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === name;
    });
    const button = matches.find(el => el.getClientRects().length > 0) ?? matches[0];
    if (!(button instanceof HTMLElement)) return false;
    button.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`No visible button "${label}"`);
};

/** Chrome on a phone, for /earn/fixed/:slug. Selectors stay here. */
export class PendlePage {
  /**
   * Freeze the UI clock 30 days before PT-sUSDS expiry. The market matured on
   * 26 Nov 2026, and a live page is what these cases assert. A new Chrome
   * session installs the same offset again.
   */
  async pinBeforeMaturity() {
    const targetMs = (PT_SUSDS_EXPIRY_SEC - 30 * 86_400) * 1000;
    await shiftPageClock(targetMs - Date.now());
  }

  /**
   * PT-sUSDS is mainnet-only. Switch before the first navigation, or a Base
   * wallet is sent away. The navigation reloads the page, so connect again
   * once the market is on screen.
   */
  async gotoConnected() {
    await this.pinBeforeMaturity();
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    await this.openSlug();
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    if (!(await browser.getUrl()).includes(`/earn/fixed/${PT_SUSDS_SLUG}`)) await this.openSlug();
  }

  async openSlug() {
    await this.open(`/earn/fixed/${PT_SUSDS_SLUG}?${GEO}`, `/earn/fixed/${PT_SUSDS_SLUG}`, async () => {
      if (!(await this.present('product-detail'))) return false;
      return true;
    });
  }

  async openLegacyMarket() {
    await this.open(
      `/earn/fixed/market/${PT_SUSDS_MARKET_ADDRESS}?${GEO}`,
      `/earn/fixed/${PT_SUSDS_SLUG}`,
      async () => true
    );
  }

  async openUnknownSlug() {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    const target = new URL('/earn/fixed/pt-does-not-exist', base).href;
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            const path = new URL(url).pathname.replace(/\/$/, '');
            if (path === '/earn') return true;
            await visit(target);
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
        { timeout: 45_000, interval: 500 }
      );
    } catch {
      throw new Error(`Unknown Pendle slug did not return to Earn (${detail})`);
    }
  }

  async expectReadOnlyShell() {
    await browser.waitUntil(
      async () => (await this.present('pendle-detail-chart')) && (await this.present('pendle-transactions')),
      { timeout: 30_000, interval: 500, timeoutMsg: 'Pendle chart or transactions did not appear' }
    );
  }

  async expectSupplyOrPosition() {
    await browser.waitUntil(
      async () => (await this.present('pendle-supply-card')) || (await this.present('pendle-position-card')),
      { timeout: 30_000, interval: 500, timeoutMsg: 'Pendle supply or position card did not appear' }
    );
  }

  async expectSupplyCard() {
    await browser.waitUntil(async () => this.present('pendle-supply-card'), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Pendle supply card did not appear'
    });
  }

  async openSupplyModal() {
    await browser.waitUntil(async () => this.present('pendle-supply-cta'), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Pendle supply action did not appear'
    });
    const clickSupply = async () => {
      await clickInPage('pendle-supply-cta');
    };
    await clickSupply();
    await browser.waitUntil(
      async () => {
        try {
          return (
            (await this.bodyIncludes(`Supply to ${PT_SUSDS_MODAL_NAME}`)) &&
            (await this.present('pendle-modal-amount-input'))
          );
        } catch (error) {
          if (!isDevtoolsDisconnect(error)) throw error;
          await this.openSlug();
          await clickSupply();
          return false;
        }
      },
      { timeout: 30_000, interval: 500, timeoutMsg: 'Pendle supply modal did not open' }
    );
  }

  private async open(path: string, includes: string, ready: () => Promise<boolean>) {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    const target = new URL(path, base).href;
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            if (!url.includes(includes)) {
              await visit(target);
              detail = url;
              return false;
            }
            await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
            if (await ready()) return true;
            detail = url;
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (isDevtoolsDisconnect(error)) {
              try {
                await this.pinBeforeMaturity();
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
      throw new Error(`Pendle page did not appear (${detail})`);
    }
  }

  private async connect() {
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

  private async switchChain(chainName: string) {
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

  private async present(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
  }

  private async bodyIncludes(text: string) {
    return browser.execute((needle: string) => (document.body?.innerText ?? '').includes(needle), text);
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
