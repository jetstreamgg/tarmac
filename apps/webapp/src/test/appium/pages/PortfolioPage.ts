import { browser, $ } from '@wdio/globals';
import { getAddress, isAddress, type Address } from 'viem';
import { NetworkName } from '../../e2e/utils/constants';
import { PT_SUSDS_EXPIRY_SEC } from '../../e2e/utils/pendleE2e';
import { advanceChainPastPendleExpiry, cheatMintPtSusds } from '../../e2e/utils/pendleOnChain';
import { claimedAccount } from '../complianceGate';
import { shiftPageClock } from '../pendingStore';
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

/** Chrome on a phone, for /portfolio. Selectors stay here. */
export class PortfolioPage {
  /** The matured case pins the UI clock. A recovered session must put that pin back. */
  private matured = false;

  /**
   * Freeze the UI clock one day past PT-sUSDS expiry. Maturity is `Date.now()`,
   * and a new Chrome session installs the same offset again.
   */
  async pinAfterMaturity() {
    const targetMs = (PT_SUSDS_EXPIRY_SEC + 86_400) * 1000;
    await shiftPageClock(targetMs - Date.now());
  }

  /**
   * 100 PT-sUSDS on the claimed account, with the fork clock past expiry.
   * The UI clock is pinned first so the portfolio document opens matured.
   */
  async stageMaturedPtSusds() {
    this.matured = true;
    await this.pinAfterMaturity();
    const account = await this.account();
    await cheatMintPtSusds(account, '100', NetworkName.mainnet);
    await advanceChainPastPendleExpiry(PT_SUSDS_EXPIRY_SEC, NetworkName.mainnet);
  }

  async openDisconnected() {
    this.matured = false;
    await this.open('/portfolio');
  }

  async openConnected() {
    this.matured = false;
    await this.open('/portfolio');
    await this.connect();
  }

  /** Fixed yield stays visible when the device's geo answer would hide it. */
  async openMatured() {
    this.matured = true;
    await this.pinAfterMaturity();
    await this.open(`/portfolio?${GEO}`);
    await this.connect();
  }

  async expectDisconnectedShell() {
    let detail = 'the shell did not appear';
    await browser
      .waitUntil(
        async () => {
          try {
            if (!(await this.onPortfolio())) {
              await this.visitPortfolio();
              detail = await browser.getUrl();
              return false;
            }
            const ready =
              (await this.present('portfolio-page')) &&
              (await this.present('portfolio-connect-card-button')) &&
              (await this.present('portfolio-statistics'));
            if (!ready) detail = 'connect prompt or statistics missing';
            return ready;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (!isDevtoolsDisconnect(error)) throw error;
            await this.visitPortfolio();
            return false;
          }
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Disconnected portfolio shell did not appear (${detail})`);
      });
  }

  async expectConnectedShell() {
    let detail = 'earnings card missing';
    await browser
      .waitUntil(
        async () => {
          try {
            if (!(await this.onPortfolio())) {
              await this.visitPortfolio();
              detail = await browser.getUrl();
              return false;
            }
            // One click per poll. A full connect wait nested here burns the
            // timeout and never looks at the earnings card.
            if (!(await this.clickConnectOnce())) {
              detail = 'wallet not connected';
              return false;
            }
            const ready =
              (await this.present('portfolio-page')) && (await this.present('stablecoin-earnings-card'));
            if (!ready) detail = 'earnings card missing';
            return ready;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (!isDevtoolsDisconnect(error)) throw error;
            await this.visitPortfolio();
            return false;
          }
        },
        { timeout: 90_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Connected portfolio shell did not appear (${detail})`);
      });
  }

  async switchToIdleTab() {
    await this.pressTab('idle');
  }

  async switchToSuppliedTab() {
    await this.pressTab('supplied');
  }

  async expectMaturedPendle() {
    let detail = 'the matured card did not appear';
    await browser
      .waitUntil(
        async () => {
          try {
            if (!(await this.onPortfolio())) {
              await this.visitPortfolio();
              detail = await browser.getUrl();
              return false;
            }
            if (!(await this.clickConnectOnce())) {
              detail = 'wallet not connected';
              return false;
            }
            const badge = await this.textOf('pendle-matured-badge');
            const ready =
              (await this.present('pendle-matured-position-card')) &&
              badge.includes('Matured') &&
              (await this.present('pendle-matured-redeem-button'));
            if (!ready) detail = badge ? `badge "${badge}"` : 'matured card missing';
            return ready;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (!isDevtoolsDisconnect(error)) throw error;
            await this.visitPortfolio();
            return false;
          }
        },
        { timeout: 90_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Matured PT-sUSDS card did not appear (${detail})`);
      });
  }

  private async pressTab(tab: 'idle' | 'supplied') {
    const testId = `portfolio-tab-${tab}`;
    await browser.waitUntil(
      async () => {
        try {
          if (!(await this.onPortfolio())) {
            await this.visitPortfolio();
            return false;
          }
          if (!(await this.clickConnectOnce())) return false;
          if (!(await this.present(testId))) return false;
          if (await this.pressed(testId)) return true;
          await clickInPage(testId);
          return this.pressed(testId);
        } catch (error) {
          if (!isDevtoolsDisconnect(error)) throw error;
          await this.visitPortfolio();
          return false;
        }
      },
      { timeout: 90_000, interval: 500, timeoutMsg: `Portfolio ${tab} tab did not select` }
    );
  }

  /** One navigation back to the portfolio document. The caller connects on the next poll. */
  private async visitPortfolio() {
    if (this.matured) await this.pinAfterMaturity();
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    const path = this.matured ? `/portfolio?${GEO}` : '/portfolio';
    await visit(new URL(path, base).href);
  }

  /** Clicks the mock wallet and accepts terms when they are up. Does not wait. */
  private async clickConnectOnce() {
    if (/0x/.test(await this.chipText())) return true;
    try {
      await clickVisibleButton('Connect Batch Mock Wallet');
      const terms = $('[data-testid="terms-modal"]');
      if ((await terms.isExisting()) && (await terms.isDisplayed())) {
        await terms.$('[role="checkbox"]').click();
        await clickVisibleButton('Agree and continue');
      }
    } catch (error) {
      if (isDevtoolsDisconnect(error)) await this.visitPortfolio();
    }
    return /0x/.test(await this.chipText());
  }

  private async open(path: string) {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    const target = new URL(path, base).href;
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            if (!(await this.onPortfolio()) || (this.matured && !url.includes(GEO))) {
              await visit(target);
              detail = url;
              return false;
            }
            await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
            if (await this.present('portfolio-page')) return true;
            detail = await browser.getUrl();
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (isDevtoolsDisconnect(error)) {
              try {
                if (this.matured) await this.pinAfterMaturity();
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
      throw new Error(`Portfolio page did not appear (${detail})`);
    }
  }

  private async connect() {
    await browser.waitUntil(() => this.clickConnectOnce(), {
      timeout: 90_000,
      interval: 1_000,
      timeoutMsg: 'Mock wallet did not connect'
    });
  }

  private async account(): Promise<Address> {
    const account = await claimedAccount();
    if (!isAddress(account)) throw new Error('No claimed account');
    return getAddress(account);
  }

  private async onPortfolio() {
    const url = await browser.getUrl();
    try {
      return new URL(url).pathname.replace(/\/$/, '') === '/portfolio';
    } catch {
      return url.includes('/portfolio');
    }
  }

  private async present(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
  }

  private async pressed(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el?.getAttribute('aria-pressed') === 'true';
    }, testId);
  }

  private async textOf(testId: string) {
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
