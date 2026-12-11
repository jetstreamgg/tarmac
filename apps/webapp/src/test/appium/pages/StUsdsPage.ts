import { browser, $ } from '@wdio/globals';
import { resetRpcShim } from '../pageRpc';
import { chromeWasJustRestored, isDevtoolsDisconnect, visit } from '../visit';

const GEO = 'geo_module_expert=true';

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

/** Chrome on a phone, for /earn/stusds. Selectors stay here. */
export class StUsdsPage {
  /** The amount last typed into the supply dialog, so a restored session can retype it. */
  private stagedAmount: string | null = null;

  /**
   * stUSDS is mainnet-only. Switch before the first navigation, or a Base wallet
   * is sent away. The navigation reloads the page, so connect again once the
   * product is on screen.
   */
  async gotoConnected() {
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    await this.open();
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    if (!(await this.onPage())) await this.open();
  }

  async expectReadOnlyShell() {
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            if (!(await this.onPage())) {
              await visit(this.href());
              detail = await browser.getUrl();
              return false;
            }
            const detailOn = await this.present('product-detail');
            const chartOn = await this.present('stusds-detail-chart');
            const transactionsOn = await this.present('stusds-transactions');
            detail = `detail ${detailOn}, chart ${chartOn}, transactions ${transactionsOn}`;
            return detailOn && chartOn && transactionsOn;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (isDevtoolsDisconnect(error)) {
              try {
                await visit(this.href());
              } catch (retry) {
                detail = retry instanceof Error ? retry.message : detail;
              }
            }
            return false;
          }
        },
        { timeout: 60_000, interval: 500 }
      );
    } catch {
      throw new Error(`stUSDS shell did not appear (${detail})`);
    }
  }

  async openSupplyModal() {
    await browser.waitUntil(
      async () => {
        try {
          if (!(await this.onPage())) {
            await visit(this.href());
            return false;
          }
          if (!(await this.clickConnectOnce())) return false;
          if (await this.dialogReady()) return true;
          if (await this.present('stusds-supply-cta')) await clickInPage('stusds-supply-cta');
          return false;
        } catch (error) {
          if (!isDevtoolsDisconnect(error)) throw error;
          try {
            await visit(this.href());
          } catch {
            return false;
          }
          return false;
        }
      },
      { timeout: 45_000, interval: 500, timeoutMsg: 'stUSDS supply modal did not open' }
    );
  }

  async fillAmount(amount: string) {
    this.stagedAmount = amount;
    try {
      if (await this.writeAmount(amount)) return;
    } catch (error) {
      if (!isDevtoolsDisconnect(error)) throw error;
    }
    await this.restoreModal();
    if (!(await this.writeAmount(amount))) throw new Error('No stUSDS amount field');
  }

  async expectReviewDisabled() {
    await browser.waitUntil(
      async () => {
        try {
          const state = await this.reviewButton();
          if (state === 'disabled') return true;
          if (state === 'missing' && chromeWasJustRestored()) await this.restoreModal();
          return false;
        } catch (error) {
          if (!isDevtoolsDisconnect(error)) throw error;
          try {
            await this.restoreModal();
          } catch {
            return false;
          }
          return false;
        }
      },
      { timeout: 15_000, interval: 300, timeoutMsg: 'Review was not disabled' }
    );
  }

  async expectAmountError(message: string) {
    let shown = '';
    await browser
      .waitUntil(
        async () => {
          try {
            if (!(await this.present('stusds-modal-amount-input'))) {
              if (chromeWasJustRestored()) await this.restoreModal();
              return false;
            }
            shown = await browser.execute(() => {
              const el = document.querySelector('[data-testid="stusds-modal-amount-error"]');
              return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
            });
            return shown === message;
          } catch (error) {
            if (!isDevtoolsDisconnect(error)) throw error;
            try {
              await this.restoreModal();
            } catch {
              return false;
            }
            return false;
          }
        },
        { timeout: 30_000, interval: 300 }
      )
      .catch(() => {
        throw new Error(`Amount error was "${shown}"`);
      });
  }

  private href() {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    return new URL(`/earn/stusds?${GEO}`, base).href;
  }

  private async open() {
    const target = this.href();
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            if (!(await this.onPage())) {
              await visit(target);
              detail = await browser.getUrl();
              return false;
            }
            await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
            if (await this.present('product-detail')) return true;
            detail = await browser.getUrl();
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
        { timeout: 90_000, interval: 1_000 }
      );
    } catch {
      throw new Error(`stUSDS page did not appear (${detail})`);
    }
  }

  /** One shot after a dropped DevTools connection: the dialog does not survive the new document. */
  private async restoreModal() {
    if (!(await this.onPage())) await visit(this.href());
    await this.clickConnectOnce();
    if (!(await this.dialogReady()) && (await this.present('stusds-supply-cta'))) {
      await clickInPage('stusds-supply-cta');
    }
    if (this.stagedAmount) await this.writeAmount(this.stagedAmount);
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
      if (isDevtoolsDisconnect(error)) {
        try {
          await visit(this.href());
        } catch {
          return false;
        }
      }
    }
    return /0x/.test(await this.chipText());
  }

  private async writeAmount(amount: string) {
    return browser.execute((next: string) => {
      const field = document.querySelector('[data-testid="stusds-modal-amount-input"]');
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

  private async dialogReady() {
    return browser.execute(() => {
      const open = [...document.querySelectorAll('[role="dialog"]')].filter(
        (el): el is HTMLElement => el instanceof HTMLElement && el.getAttribute('data-state') !== 'closed'
      );
      const text = open.map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim()).join('\n');
      const field = document.querySelector('[data-testid="stusds-modal-amount-input"]');
      return text.includes('Supply to stUSDS') && field instanceof HTMLElement;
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

  private async onPage() {
    return (await browser.getUrl()).toLowerCase().includes('/earn/stusds');
  }

  private async present(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
