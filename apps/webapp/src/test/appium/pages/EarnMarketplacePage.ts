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

/** Chrome on a phone, for /earn. Selectors stay here. */
export class EarnMarketplacePage {
  async open(search = '') {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    const target = new URL(search ? `/earn?${search}` : '/earn', base).href;
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            if (!this.urlMatches(url, search)) {
              await visit(target);
              detail = url;
              return false;
            }
            await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
            if (await this.shown('earn-opportunities')) return true;
            detail = url;
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : 'the page did not answer';
            return false;
          }
        },
        { timeout: 90_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Earn page did not appear (${detail})`);
      });
  }

  async expectDefaultShell() {
    await this.expectShown('earn-featured-cards');
    await this.expectShown('earn-opportunities-table');
  }

  async expectTokenFilterActive() {
    let label = '';
    await browser
      .waitUntil(
        async () => {
          label = await this.text('earn-clear-filters');
          return /\(\d+\)/.test(label) && (await this.shown('earn-clear-filters'));
        },
        { timeout: 30_000, interval: 250 }
      )
      .catch(() => {
        throw new Error(`Clear filters was "${label}"`);
      });
  }

  /** The app loader can send a funded wallet to Portfolio. Come back for the row. */
  async connectAndReturn(search: string) {
    await resetRpcShim();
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
      { timeout: 90_000, interval: 500, timeoutMsg: 'Mock wallet did not connect' }
    );
    await this.open(search);
  }

  /**
   * Below the md tier the opportunities table is an accordion. Expanding the
   * savings card and choosing View details is the row click.
   */
  async openSavingsDetail() {
    await browser.waitUntil(async () => this.shown('earn-card-toggle-savings'), {
      timeout: 30_000,
      interval: 250,
      timeoutMsg: 'The savings card did not appear'
    });
    await clickInPage('earn-card-toggle-savings');
    await browser.waitUntil(async () => this.shown('earn-card-detail-savings'), {
      timeout: 15_000,
      interval: 200,
      timeoutMsg: 'The savings card did not expand'
    });
    const clicked = await browser.execute(() => {
      const detail = document.querySelector('[data-testid="earn-card-detail-savings"]');
      const button = [...(detail?.querySelectorAll('button') ?? [])].find(
        el => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'View details'
      );
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    if (!clicked) throw new Error('View details was not on the savings card');
    let path = '';
    await browser
      .waitUntil(
        async () => {
          path = await browser.execute(() => location.pathname);
          return /^\/earn\/savings$/.test(path) && (await this.shown('product-detail'));
        },
        { timeout: 30_000, interval: 250 }
      )
      .catch(() => {
        throw new Error(`Savings detail did not open (${path || 'unknown'})`);
      });
  }

  private urlMatches(url: string, search: string) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.pathname !== '/earn') return false;
    const wanted = new URLSearchParams(search);
    for (const [key, value] of wanted) {
      if (parsed.searchParams.get(key) !== value) return false;
    }
    return true;
  }

  private async expectShown(testId: string) {
    await browser.waitUntil(async () => this.shown(testId), {
      timeout: 30_000,
      interval: 250,
      timeoutMsg: `${testId} did not appear`
    });
  }

  private async shown(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el instanceof HTMLElement && el.getClientRects().length > 0;
    }, testId);
  }

  private async text(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    }, testId);
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
