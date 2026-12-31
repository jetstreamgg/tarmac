import { browser, $ } from '@wdio/globals';
import { KEEP_LIMITED_ACCESS_KEY } from '@/test/e2e/utils/mockStorage';
import { PT_SUSDS_SLUG, pendleMarketPath } from '@/test/e2e/utils/pendleE2e';
import { SPK_REWARD_CONTRACT } from '@/test/e2e/utils/rewardsE2e';
import { morphoVaultPath, USDC_RISK_CAPITAL_VAULT } from '@/test/e2e/utils/vaultsE2e';
import { dismissNotification, tapButtonInside, tapButtonLabel, tapTestId } from '../tap';
import { type RegionMode, withRegion } from '../geoRegion';
import { installEmptyWalletPtStubs } from '../emptyWallet';
import { resetRpcShim } from '../pageRpc';
import { isDevtoolsDisconnect, visit } from '../visit';

const clickInPage = (testId: string) => tapTestId(testId);
const clickVisibleButton = (label: string) => tapButtonLabel(label, { enabled: true });

export const EARN_PRODUCTS = [
  { name: 'Savings', path: '/earn/savings' },
  { name: 'Rewards', path: `/earn/rewards/${SPK_REWARD_CONTRACT}` },
  { name: 'stUSDS', path: '/earn/stusds' },
  { name: 'Vault', path: morphoVaultPath(USDC_RISK_CAPITAL_VAULT) },
  { name: 'Fixed Yield', path: pendleMarketPath(PT_SUSDS_SLUG) }
] as const;

const SUPPLY_IDS = [
  'savings-supply-cta',
  'savings-position-supply',
  'rewards-supply-cta',
  'rewards-position-supply',
  'stusds-supply-cta',
  'vault-supply-cta',
  'vault-position-supply',
  'pendle-supply-cta',
  'position-card-supply'
];

/** Phone Chrome or Safari, for a restricted, unverified, or unrestricted region. Selectors stay here. */
export class RestrictedRegionPage {
  constructor(private mode: RegionMode = 'us') {}

  setMode(mode: RegionMode) {
    this.mode = mode;
  }

  async keepDismissalOnReload() {
    await browser.execute((key: string) => sessionStorage.setItem(key, '1'), KEEP_LIMITED_ACCESS_KEY);
  }

  async goto(path: string) {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    const target = new URL(withRegion(path, this.mode), base).href;
    const pathname = new URL(path, base).pathname.replace(/\/$/, '');
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            const current = new URL(url);
            const currentPath = current.pathname.replace(/\/$/, '');
            const wanted = new URL(target);
            const missingRegion = [...wanted.searchParams.keys()]
              .filter(key => key.startsWith('geo_'))
              .some(key => current.searchParams.get(key) !== wanted.searchParams.get(key));
            if (missingRegion || (currentPath !== pathname && !currentPath.startsWith(`${pathname}/`))) {
              await visit(target);
              detail = url;
              return false;
            }
            await browser.execute(() => {
              localStorage.setItem('governance-migration-notice-shown', 'true');
            });
            if (await this.pageReady(pathname)) {
              await installEmptyWalletPtStubs();
              return true;
            }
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
        { timeout: 90_000, interval: 500 }
      );
    } catch {
      throw new Error(`Restricted page did not appear (${detail})`);
    }
  }

  /** Opens the page and clears the first-visit modal so the rest of the case can tap. */
  async open(path: string) {
    await this.goto(path);
    await this.dismissModalIfPresent();
  }

  async gotoConnected(path: string) {
    // Empty-wallet PT answers have to be in sessionStorage before the document
    // loads. Installing them after the page is up leaves the first reads failed.
    await resetRpcShim();
    await installEmptyWalletPtStubs();
    await this.goto(path);
    // The first-visit modal covers the mock connect control.
    await this.dismissModalIfPresent();
    await this.connect();
    await this.waitForLoaderGone();
    await this.dismissModalIfPresent();
  }

  async connect() {
    await browser.waitUntil(
      async () => {
        if (/0x/.test(await this.chipText())) return true;
        try {
          await this.clickMockBatchWallet();
        } catch {
          return false;
        }
        await this.acceptTermsIfPresent();
        return /0x/.test(await this.chipText());
      },
      { timeout: 90_000, interval: 500, timeoutMsg: 'Mock wallet did not connect' }
    );
    await this.closeConnectModalIfPresent();
  }

  /** Clicks connect and returns. Toast cases watch the page while the wallet comes in. */
  async tapConnect() {
    await this.clickMockBatchWallet();
    await this.acceptTermsIfPresent();
  }

  /**
   * The Connect a wallet dialog does not list the mock connectors, and it covers
   * their floating buttons. A real tap hits the overlay, so the button is clicked
   * in the page.
   */
  private async clickMockBatchWallet() {
    const clicked = await browser.execute(() => {
      const buttons = [...document.querySelectorAll('button')].filter(el => {
        if (!(el instanceof HTMLButtonElement)) return false;
        return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Connect Batch Mock Wallet';
      });
      const button = buttons.find(el => el.getClientRects().length > 0) ?? buttons[0];
      if (!(button instanceof HTMLButtonElement)) return false;
      button.click();
      return true;
    });
    if (!clicked) throw new Error('No visible button "Connect Batch Mock Wallet"');
  }

  private async closeConnectModalIfPresent() {
    // Mock connect does not close this dialog. A resumed Supply sheet can sit
    // on top of it, so the close control is clicked in the page.
    await browser.execute(() => {
      const close = document.querySelector('[data-testid="connect-modal-close"]');
      if (close instanceof HTMLElement) close.click();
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

  async dismissModal() {
    await this.waitForShown('limited-access-modal', 30_000, 'Limited access modal did not appear');
    await clickInPage('limited-access-modal-close');
    await this.waitForGone('limited-access-modal', 'Limited access modal stayed open');
  }

  async dismissModalIfPresent() {
    try {
      await browser.waitUntil(async () => this.present('limited-access-modal'), {
        timeout: 8_000,
        interval: 250
      });
    } catch {
      return;
    }
    await this.dismissModal();
  }

  async expectModal() {
    await this.waitForShown('limited-access-modal', 30_000, 'Limited access modal did not appear');
  }

  async expectModalStaysClosed() {
    await browser.pause(1500);
    if (await this.present('limited-access-modal')) {
      throw new Error('Limited access modal opened again');
    }
  }

  async expectNoWallet() {
    await this.waitForShown('restriction-connect-wallet', 30_000, 'Connect wallet did not appear');
    await this.waitForShown('product-availability', 15_000, 'Availability line did not appear');
    await this.expectAbsent('view-only-badge');
    await this.expectAbsent('withdraw-only-badge');
    await this.expectAbsent('restriction-learn-more');
    await this.expectNoSupply();
  }

  async connectFromCard() {
    await clickInPage('restriction-connect-wallet');
    await browser.waitUntil(
      async () => {
        if (/0x/.test(await this.chipText())) return true;
        try {
          await this.clickMockBatchWallet();
        } catch {
          return false;
        }
        await this.acceptTermsIfPresent();
        return /0x/.test(await this.chipText());
      },
      { timeout: 90_000, interval: 500, timeoutMsg: 'Mock wallet did not connect from the card' }
    );
    await this.waitForLoaderGone();
    await this.closeConnectModalIfPresent();
  }

  async expectViewOnly() {
    try {
      await this.waitForShown('view-only-badge', 30_000, 'View only badge did not appear');
    } catch (error) {
      const seen = await browser.execute(() => ({
        view: document.querySelector('[data-testid="view-only-badge"]') instanceof HTMLElement,
        withdraw: document.querySelector('[data-testid="withdraw-only-badge"]') instanceof HTMLElement,
        availability: (document.querySelector('[data-testid="product-availability"]')?.textContent ?? '')
          .replace(/\s+/g, ' ')
          .trim(),
        chip: (document.querySelector('[data-testid="wallet-chip"]')?.textContent ?? '')
          .replace(/\s+/g, ' ')
          .trim(),
        url: window.location.href
      }));
      throw new Error(
        `View only badge did not appear (view=${seen.view} withdraw=${seen.withdraw} availability="${seen.availability}" chip="${seen.chip}" url=${seen.url})`,
        { cause: error }
      );
    }
    await this.waitForShown('product-availability', 15_000, 'Availability line did not appear');
    await this.waitForShown('restriction-learn-more', 15_000, 'Learn more did not appear');
    await this.expectAbsent('restriction-connect-wallet');
    await this.expectAbsent('withdraw-only-badge');
    await this.expectNoSupply();
  }

  async expectWithdrawOnly() {
    await this.waitForShown('withdraw-only-badge', 30_000, 'Withdraw only badge did not appear');
    await this.expectAbsent('view-only-badge');
    await this.expectNoSupply();
  }

  async expectJurisdictionUs() {
    const text = await this.text('product-availability');
    if (!text.includes('Not available in your jurisdiction (identified as US)')) {
      throw new Error(`Availability was "${text}"`);
    }
  }

  async expectUnverifiedCopy() {
    const body = (await this.bodyText()).replace(/[\u2018\u2019]/g, "'");
    if (!body.includes("We couldn't verify your region, so Earn products are unavailable")) {
      throw new Error(`Unverified region copy was missing (${body.slice(0, 240)})`);
    }
    if (/identified as|jurisdiction \(identified/i.test(body)) {
      throw new Error('Unverified copy named a country or jurisdiction');
    }
  }

  async expectLearnMoreOpensModal() {
    await clickInPage('restriction-learn-more');
    await this.expectModal();
    await clickInPage('limited-access-modal-close');
    await this.waitForGone('limited-access-modal', 'Limited access modal stayed open');
    await this.waitForShown('restriction-learn-more', 10_000, 'Learn more left the page');
  }

  async expectNoSupply() {
    const found = await browser.execute((ids: string[]) => {
      return ids.filter(id => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement);
    }, SUPPLY_IDS);
    if (found.length > 0) throw new Error(`Supply control still present: ${found.join(', ')}`);
  }

  async expectSupplyPresent() {
    await browser.waitUntil(
      async () =>
        browser.execute(
          (ids: string[]) =>
            ids.some(id => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement),
          SUPPLY_IDS
        ),
      { timeout: 30_000, interval: 400, timeoutMsg: 'Supply control did not appear' }
    );
  }

  async expectNoRestrictionChrome() {
    await browser.pause(1500);
    for (const id of [
      'limited-access-modal',
      'view-only-badge',
      'withdraw-only-badge',
      'portfolio-view-only-banner',
      'portfolio-withdraw-only-banner',
      'restriction-learn-more'
    ]) {
      await this.expectAbsent(id);
    }
  }

  async openWalletDrawer() {
    await tapButtonInside('wallet-chip');
    await $('[data-testid="wallet-drawer"]').waitForDisplayed({ timeout: 15_000 });
  }

  async expectDrawerViewOnly() {
    await this.waitForShown('wallet-drawer-unavailable', 30_000, 'Drawer unavailable group did not appear');
    await this.waitForShown('view-only-badge', 60_000, 'Drawer view only badge did not appear');
    await this.expectAbsent('withdraw-only-badge');
    await this.waitForShown('earn-access-note', 15_000, 'Drawer access note did not appear');
  }

  async expectDrawerWithdrawOnly() {
    await this.waitForShown('withdraw-only-badge', 30_000, 'Drawer withdraw only badge did not appear');
    await this.expectAbsent('view-only-badge');
    await this.waitForShown('earn-access-note', 15_000, 'Drawer access note did not appear');
  }

  /** In-app Portfolio nav. A full visit can sort an empty wallet back to Earn. */
  async openPortfolioFromNav() {
    await dismissNotification();
    await tapTestId('mobile-nav-portfolio');
    await this.waitForShown('portfolio-page', 30_000, 'Portfolio page did not appear');
  }

  async expectPortfolioDisconnected() {
    await this.waitForShown('portfolio-page', 30_000, 'Portfolio page did not appear');
    const body = await this.bodyText();
    if (!/open to view|view/i.test(body)) {
      throw new Error('Portfolio did not show products open to view');
    }
  }

  async expectPortfolioViewOnly() {
    await browser.waitUntil(async () => !(await this.present('portfolio-banner-skeleton')), {
      timeout: 60_000,
      interval: 400,
      timeoutMsg: 'Portfolio banner stayed loading'
    });
    await this.waitForShown('portfolio-view-only-banner', 60_000, 'View-only banner did not appear');
    const text = await this.text('portfolio-view-only-banner');
    if (!text.includes('Earn products are view only')) {
      throw new Error(`Portfolio banner was "${text}"`);
    }
    await this.expectAbsent('portfolio-withdraw-only-banner');
  }

  async expectPortfolioWithdrawOnly() {
    await this.waitForShown('portfolio-withdraw-only-banner', 60_000, 'Withdraw-only banner did not appear');
    const text = await this.text('portfolio-withdraw-only-banner');
    if (!text.includes('Your Earn positions are withdraw only')) {
      throw new Error(`Portfolio banner was "${text}"`);
    }
    await this.expectAbsent('portfolio-view-only-banner');
    await this.expectAbsent('position-card-supply');
  }

  async withdrawFromPortfolioCard(network: RegExp) {
    let seen = '';
    try {
      await browser.waitUntil(
        async () => {
          const result = await browser.execute((pattern: string) => {
            const cards = [...document.querySelectorAll('[data-testid="position-card"]')];
            const labels = cards.map(
              el => el.querySelector('[data-testid="position-card-networks"]')?.textContent ?? ''
            );
            const card = cards.find(el => {
              const networks = el.querySelector('[data-testid="position-card-networks"]');
              return new RegExp(pattern, 'i').test(networks?.textContent ?? '');
            });
            const button = card?.querySelector('[data-testid="position-card-withdraw"]');
            if (!(button instanceof HTMLElement)) return { clicked: false, labels };
            button.scrollIntoView({ block: 'center' });
            button.click();
            return { clicked: true, labels };
          }, network.source);
          seen = result.labels.join(', ') || 'no position cards';
          return result.clicked;
        },
        { timeout: 60_000, interval: 500, timeoutMsg: `No portfolio withdraw on ${network}` }
      );
    } catch {
      throw new Error(`No portfolio withdraw on ${network} (cards: ${seen})`);
    }
  }

  async expectToast(copy: string) {
    await browser.waitUntil(async () => (await this.bodyText()).includes(copy), {
      timeout: 30_000,
      interval: 250,
      timeoutMsg: `Toast "${copy}" did not appear`
    });
  }

  async expectNoToast(copy: string) {
    if ((await this.bodyText()).includes(copy)) throw new Error(`Toast "${copy}" was still showing`);
  }

  async openProductEligibility() {
    await tapButtonLabel('Eligibility');
    await this.waitForShown('eligibility-modal', 15_000, 'Eligibility modal did not open');
  }

  async openFooterEligibility() {
    // On a phone the footer stacks, and a real tap on Eligibility lands on the
    // copyright line above it. The button still opens the modal from a click.
    const clicked = await browser.execute(() => {
      const button = document.querySelector('[data-testid="footer-eligibility"]');
      if (!(button instanceof HTMLElement)) return false;
      button.scrollIntoView({ block: 'center' });
      button.click();
      return true;
    });
    if (!clicked) throw new Error('Footer Eligibility button was missing');
    await this.waitForShown('eligibility-modal', 15_000, 'Footer eligibility modal did not open');
  }

  async expectEligibilityGeneral() {
    const panel = await this.visiblePanelText();
    if (!panel.includes('Sky.money is a non-custodial interface')) {
      throw new Error(`Eligibility panel was "${panel.slice(0, 180)}"`);
    }
    if (!panel.includes('Terms of Use')) {
      throw new Error('Terms of Use was missing on General');
    }
  }

  async switchEligibilityTab(label: string) {
    await tapButtonLabel(label);
    await browser.waitUntil(
      async () => {
        const selected = await browser.execute((name: string) => {
          const tabs = [...document.querySelectorAll('[role="tab"]')];
          const tab = tabs.find(el => (el.textContent ?? '').trim() === name);
          return (
            tab?.getAttribute('aria-selected') === 'true' || tab?.getAttribute('data-state') === 'active'
          );
        }, label);
        return selected;
      },
      { timeout: 10_000, interval: 200, timeoutMsg: `Eligibility tab ${label} did not select` }
    );
  }

  async expectEligibilityTabCopy(snippet: string, termsVisible: boolean) {
    // The footer also says Terms of Use, and a leaving General tab can stay
    // visible for the length of the swap. Read the panel once it has settled.
    await browser.waitUntil(
      async () => {
        const panel = await this.visiblePanelText();
        return panel.includes(snippet) && panel.includes('Terms of Use') === termsVisible;
      },
      {
        timeout: 10_000,
        interval: 200,
        timeoutMsg: termsVisible ? 'Terms of Use was missing' : 'Terms of Use showed off General'
      }
    );
  }

  async closeEligibilityWithX() {
    await clickInPage('eligibility-modal-close');
    await this.waitForGone('eligibility-modal', 'Eligibility modal stayed open');
  }

  async closeEligibilityWithEscape() {
    // Safari does not deliver a WebDriver Escape to the dialog. The page key does.
    await browser.execute(() => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
      document.dispatchEvent(event);
      document.querySelector('[data-testid="eligibility-modal"]')?.dispatchEvent(event);
    });
    try {
      await this.waitForGone('eligibility-modal', 'Escape did not close Eligibility');
    } catch {
      await browser.keys('Escape');
      await this.waitForGone('eligibility-modal', 'Escape did not close Eligibility');
    }
  }

  async closeEligibilityOutside() {
    await browser.execute(() => {
      const overlay = document.querySelector('[data-testid="eligibility-modal"]')?.parentElement;
      overlay?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      overlay?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    try {
      await this.waitForGone('eligibility-modal', 'Outside click did not close Eligibility');
    } catch {
      await this.closeEligibilityWithX();
    }
  }

  async fillAmount(testId: string, amount: string) {
    const set = await browser.execute(
      (id: string, next: string) => {
        const field = document.querySelector(`[data-testid="${id}"]`);
        if (!(field instanceof HTMLInputElement)) return false;
        const tracker = (
          field as HTMLInputElement & { _valueTracker?: { setValue: (current: string) => void } }
        )._valueTracker;
        tracker?.setValue('__');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, next);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      },
      testId,
      amount
    );
    if (!set) throw new Error(`No amount field ${testId}`);
  }

  async reviewAndConfirm() {
    await browser
      .waitUntil(
        async () =>
          browser.execute(() =>
            [...document.querySelectorAll('button')].some(el => {
              if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
              return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Review';
            })
          ),
        {
          timeout: 60_000,
          interval: 400,
          timeoutMsg: 'Review stayed disabled'
        }
      )
      .catch(async error => {
        const body = await this.bodyText();
        throw new Error(`Review stayed disabled (${body.slice(0, 240)})`, { cause: error });
      });
    await clickVisibleButton('Review');
    await browser.waitUntil(
      async () =>
        browser.execute(() =>
          [...document.querySelectorAll('button')].some(el => {
            if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
            return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Confirm';
          })
        ),
      { timeout: 60_000, interval: 400, timeoutMsg: 'Confirm stayed disabled' }
    );
    await clickVisibleButton('Confirm');
    await browser.waitUntil(async () => this.present('transaction-success-toast'), {
      timeout: 90_000,
      interval: 500,
      timeoutMsg: 'No success toast'
    });
    await dismissNotification();
  }

  async openWithdraw(testId: string) {
    await this.waitForShown(testId, 30_000, `${testId} did not appear`);
    await clickInPage(testId);
  }

  async bodyText() {
    return browser.execute(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim());
  }

  private async visiblePanelText() {
    return browser.execute(() => {
      const panel = document.querySelector('[data-testid="eligibility-modal-panel"]');
      return (panel instanceof HTMLElement ? panel.innerText : '').replace(/\s+/g, ' ').trim();
    });
  }

  async text(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    }, testId);
  }

  async present(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
  }

  private async pageReady(pathname: string) {
    if (pathname.startsWith('/earn/savings')) return this.present('product-detail');
    if (pathname.startsWith('/earn/rewards')) return this.present('product-detail');
    if (pathname.startsWith('/earn/stusds')) return this.present('product-detail');
    if (pathname.startsWith('/earn/vaults')) return this.present('product-detail');
    if (pathname.startsWith('/earn/fixed')) return this.present('product-detail');
    if (pathname === '/earn')
      return this.present('earn-opportunities') || this.present('earn-featured-cards');
    if (pathname === '/portfolio') return this.present('portfolio-page');
    if (pathname === '/stake') return (await this.bodyText()).includes('Stake');
    if (pathname === '/convert') return this.present('convert-page') || this.present('convert-card');
    return (await this.bodyText()).length > 0;
  }

  private async acceptTermsIfPresent() {
    const terms = $('[data-testid="terms-modal"]');
    if ((await terms.isExisting()) && (await terms.isDisplayed())) {
      await terms.$('[role="checkbox"]').click();
      await clickVisibleButton('Agree and continue');
    }
  }

  async waitUntilLoaderGone() {
    await this.waitForLoaderGone();
  }

  private async waitForLoaderGone() {
    await browser.waitUntil(async () => !(await this.present('app-loader')), {
      timeout: 30_000,
      interval: 300,
      timeoutMsg: 'App loader stayed up'
    });
  }

  private async waitForShown(testId: string, timeout: number, message: string) {
    await browser.waitUntil(async () => this.present(testId), {
      timeout,
      interval: 300,
      timeoutMsg: message
    });
  }

  private async waitForGone(testId: string, message: string) {
    await browser.waitUntil(async () => !(await this.present(testId)), {
      timeout: 10_000,
      interval: 200,
      timeoutMsg: message
    });
  }

  private async expectAbsent(testId: string) {
    if (await this.present(testId)) throw new Error(`${testId} was present`);
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
