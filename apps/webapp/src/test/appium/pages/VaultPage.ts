import { browser, $ } from '@wdio/globals';
import { AMPLE_VAULT_LIQUIDITY, MORPHO_LIQUIDITY_KEY } from '../../e2e/utils/browserRpcShim';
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

const reviewEnabled = () =>
  browser.execute(() =>
    [...document.querySelectorAll('button')].some(el => {
      if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
      return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Review';
    })
  );

/** Chrome on a phone, for /earn/vaults/morpho/:address. Selectors stay here. */
export class VaultPage {
  /**
   * Vaults are mainnet-only. Switch before the first navigation, or a Base wallet
   * is sent away. The navigation itself reloads the page and the mock wallet
   * reconnects after it, so connect again once the vault is on screen.
   */
  async gotoConnected(vaultAddress: string) {
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    await this.open(vaultAddress);
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    const url = (await browser.getUrl()).toLowerCase();
    if (!url.includes(`/earn/vaults/morpho/${vaultAddress.toLowerCase()}`)) await this.open(vaultAddress);
  }

  /**
   * The withdraw limit is the liquidity Morpho reports for the live vault. A
   * fully lent-out vault leaves Review disabled, so the withdraw case stores
   * an ample figure for the next load.
   */
  async reportAmpleLiquidity(value = AMPLE_VAULT_LIQUIDITY) {
    await browser.execute(
      (key: string, next: string) => sessionStorage.setItem(key, next),
      MORPHO_LIQUIDITY_KEY,
      value
    );
  }

  async open(vaultAddress: string) {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    // Playwright fulfills geo-config with vaults enabled. The device browser
    // hits the real lookup, and a restrictive answer redirects this URL away.
    // The visit before this one lands on "/" and forwards to Earn; on Safari
    // that forward can replace a vault navigation that is already in flight.
    const target = new URL(`/earn/vaults/morpho/${vaultAddress}?geo_module_vaults=true`, base).href;
    const path = `/earn/vaults/morpho/${vaultAddress.toLowerCase()}`;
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
            return false;
          }
        },
        { timeout: 90_000, interval: 1_000 }
      );
    } catch {
      throw new Error(`Vault page did not appear (${detail})`);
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
        (await this.present('vault-detail-chart')) &&
        (await this.present('vault-strategy')) &&
        (await this.present('vault-transactions')),
      { timeout: 30_000, interval: 500, timeoutMsg: 'Vault chart, strategy, or transactions did not appear' }
    );
  }

  async openSupplyModal(vaultName: string) {
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          const state = await this.cardState();
          detail = state;
          return state.startsWith('ready');
        },
        { timeout: 60_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Supply action did not appear (${detail || 'no card'})`);
      });
    const clicked = await browser.execute(() => {
      const el = document.querySelector(
        '[data-testid="vault-position-supply"], [data-testid="vault-supply-cta"]'
      );
      if (!(el instanceof HTMLElement)) return false;
      el.click();
      return true;
    });
    if (!clicked) throw new Error('No supply action to click');
    await this.waitForDialog(`Supply to ${vaultName}`);
  }

  async openWithdrawModal(vaultName: string) {
    await browser.waitUntil(async () => this.present('vault-position-withdraw'), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Withdraw action did not appear'
    });
    await clickInPage('vault-position-withdraw');
    await this.waitForDialog(`Withdraw from ${vaultName}`);
  }

  async fillAmount(amount: string) {
    const set = await browser.execute((next: string) => {
      const field = document.querySelector('[data-testid="vault-modal-amount-input"]');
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
    if (!set) throw new Error('No vault amount field');
  }

  async expectReviewDisabled() {
    await browser.waitUntil(async () => (await this.reviewButton()) === 'disabled', {
      timeout: 15_000,
      interval: 200,
      timeoutMsg: 'Review was not disabled'
    });
  }

  async expectAmountError(message: string | null) {
    let shown = '';
    await browser
      .waitUntil(
        async () => {
          shown = await browser.execute(() => {
            const el = document.querySelector('[data-testid="vault-modal-amount-error"]');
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
    await browser.waitUntil(async () => this.present('vault-modal-row-Supply'), {
      timeout: 15_000,
      interval: 200,
      timeoutMsg: 'Supply row did not appear'
    });
  }

  /** The entry grid rewrites the Supply cell as the typed amount changes. */
  async expectSupplyRowContains(text: string) {
    await this.expectText('vault-modal-row-Supply', text);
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
            await clickInPage('vault-modal-amount-max');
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

  async expectParsedAmount(check: (value: number) => boolean, label: string) {
    let raw = '';
    await browser
      .waitUntil(
        async () => {
          raw = await this.amountValue();
          const parsed = Number.parseFloat(raw);
          return Number.isFinite(parsed) && check(parsed);
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`${label}. Amount was "${raw}"`);
      });
  }

  async expectPosition() {
    await browser.waitUntil(async () => this.present('vault-position-card'), {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: 'Vault position did not appear'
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

  async amountValue() {
    return browser.execute(() => {
      const field = document.querySelector('[data-testid="vault-modal-amount-input"]');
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

  private async cardState() {
    return browser.execute(() => {
      const ids = [
        'vault-supply-cta',
        'vault-position-supply',
        'vault-supply-card',
        'vault-position-card',
        'vault-position-card-skeleton',
        'vault-position-card-error'
      ].filter(id => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement);
      return ids[0]
        ? `${ids.includes('vault-supply-cta') || ids.includes('vault-position-supply') ? 'ready' : 'waiting'}:${ids.join(',')}`
        : 'waiting:none';
    });
  }

  private async expectText(testId: string, includes: string) {
    let shown = '';
    await browser
      .waitUntil(
        async () => {
          shown = await browser.execute((id: string) => {
            const el = document.querySelector(`[data-testid="${id}"]`);
            return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
          }, testId);
          return shown.includes(includes);
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`[data-testid="${testId}"] was "${shown}"`);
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
      (await this.present('vault-detail-chart')) ||
      (await this.present('vault-supply-card')) ||
      (await this.present('vault-position-card'))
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
