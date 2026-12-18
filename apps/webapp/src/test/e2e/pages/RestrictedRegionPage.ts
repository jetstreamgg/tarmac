import { expect, type Page } from '@playwright/test';
import { restrictedLimitedAccessContract } from '../contracts/restricted-limited-access.contract';
import { restrictedPortfolioContract } from '../contracts/restricted-portfolio.contract';
import { restrictedProductContract } from '../contracts/restricted-product.contract';
import { restrictedWalletDrawerContract } from '../contracts/restricted-wallet-drawer.contract';
import { connectAndVerify } from '../utils/connectAndVerify';
import { formatContractContext, locate } from './locate';

/**
 * What a restricted region adds to the app (Gate 4): the limited access modal,
 * the product restriction states, the drawer groups and the Portfolio banners.
 * The products' own controls stay on their page objects.
 *
 * Test ids only: the copy is not final (APP-741).
 */
export class RestrictedRegionPage {
  constructor(private readonly page: Page) {}

  // --- Limited access modal ---

  modal = () => locate(this.page, { testId: 'limited-access-modal' }, restrictedLimitedAccessContract);

  modalClose = () =>
    locate(this.page, { testId: 'limited-access-modal-close' }, restrictedLimitedAccessContract);

  async dismissModal() {
    await expect(this.modal()).toBeVisible({ timeout: 30_000 });
    await this.modalClose().click();
    await expect(this.modal()).toHaveCount(0);
  }

  /** The modal opens a moment after the page is ready, so this outlasts that hold. */
  async expectModalStaysClosed() {
    await this.page.waitForTimeout(1500);
    await expect(this.modal()).toHaveCount(0);
  }

  /**
   * Opens a page and dismisses the modal. The mock wallet clears localStorage
   * when the app boots, so every full page load is a first visit here.
   */
  async goto(path: string) {
    await this.page.goto(path);
    await this.dismissModal();
  }

  async gotoConnected(path: string) {
    await this.goto(path);
    await connectAndVerify(this.page, { batch: true });
  }

  // --- Product pages ---

  viewOnlyBadge = () => locate(this.page, { testId: 'view-only-badge' }, restrictedProductContract);

  withdrawOnlyBadge = () => locate(this.page, { testId: 'withdraw-only-badge' }, restrictedProductContract);

  withdrawOnlyNote = () => locate(this.page, { testId: 'withdraw-only-note' }, restrictedProductContract);

  availability = () => locate(this.page, { testId: 'product-availability' }, restrictedProductContract);

  learnMore = () => locate(this.page, { testId: 'restriction-learn-more' }, restrictedProductContract);

  connectWallet = () =>
    locate(this.page, { testId: 'restriction-connect-wallet' }, restrictedProductContract);

  /** Every product's Supply control, on the entry card and on the position card. */
  supplyControls = () =>
    this.page.getByTestId(/^(savings|rewards|stusds|vault|pendle)-(supply-cta|position-supply)$/);

  async expectNoWallet() {
    await expect(this.connectWallet()).toBeVisible({ timeout: 30_000 });
    await expect(this.availability()).toBeVisible();
    await expect(this.viewOnlyBadge()).toHaveCount(0);
    await expect(this.withdrawOnlyBadge()).toHaveCount(0);
    await expect(this.learnMore()).toHaveCount(0);
    await expect(this.supplyControls()).toHaveCount(0);
  }

  /**
   * Connects while the modal opened by the card's own button is up, then checks
   * that nothing opens in its place: Supply's button resumes its modal here.
   */
  async connectFromCard() {
    await this.connectWallet().click();
    const close = locate(this.page, { testId: 'connect-modal-close' }, restrictedProductContract);
    await expect(close).toBeVisible();
    // The modal doesn't list the mock connectors, and it covers their buttons.
    await this.page
      .getByText('Connect Batch Mock Wallet', { exact: true })
      .filter({ visible: true })
      .dispatchEvent('click');
    await expect(this.page.getByTestId('wallet-chip')).toContainText(/0x/, { timeout: 15_000 });
    await expect(this.page.getByTestId('app-loader')).toHaveCount(0, { timeout: 30_000 });
    // Only its own connectors close the modal; a resumed action would open after it.
    await close.click();
    await this.page.waitForTimeout(1500);
    await expect(this.page.getByRole('dialog')).toHaveCount(0);
  }

  async expectViewOnly() {
    await expect(this.viewOnlyBadge()).toBeVisible({ timeout: 30_000 });
    await expect(this.availability()).toBeVisible();
    await expect(this.learnMore()).toBeVisible();
    await expect(this.connectWallet()).toHaveCount(0);
    await expect(this.withdrawOnlyBadge()).toHaveCount(0);
    await expect(this.supplyControls()).toHaveCount(0);
  }

  /**
   * "Learn more" opens the limited access modal in place, without the first
   * visit's confirmation button, and closing it leaves the page as it was.
   */
  async expectLearnMoreOpensModal() {
    await this.learnMore().click();
    await expect(this.modal()).toBeVisible();
    // The only buttons are the modal's close control: no "I understand".
    await expect(this.modal().getByRole('button')).toHaveCount(1);
    await this.modalClose().click();
    await expect(this.modal()).toHaveCount(0);
    await expect(this.learnMore()).toBeVisible();
  }

  async expectWithdrawOnly() {
    await expect(this.withdrawOnlyBadge()).toBeVisible({ timeout: 30_000 });
    await expect(this.withdrawOnlyNote()).toBeVisible({ timeout: 30_000 });
    await expect(this.viewOnlyBadge()).toHaveCount(0);
    await expect(this.supplyControls()).toHaveCount(0);
  }

  // --- Wallet drawer ---

  drawerAvailable = () =>
    locate(this.page, { testId: 'wallet-drawer-available' }, restrictedWalletDrawerContract);

  drawerUnavailable = () =>
    locate(this.page, { testId: 'wallet-drawer-unavailable' }, restrictedWalletDrawerContract);

  drawerNote = () => locate(this.page, { testId: 'earn-access-note' }, restrictedWalletDrawerContract);

  // --- Portfolio ---

  withdrawOnlyBanner = () =>
    locate(this.page, { testId: 'portfolio-withdraw-only-banner' }, restrictedPortfolioContract);

  viewOnlyBanner = () =>
    locate(this.page, { testId: 'portfolio-view-only-banner' }, restrictedPortfolioContract);

  cardWithdraw = () => locate(this.page, { testId: 'position-card-withdraw' }, restrictedPortfolioContract);

  /** Withdraw on the card of the position held on `network` (one card per network). */
  cardWithdrawOn = (network: RegExp) =>
    this.page
      .getByTestId('position-card')
      .filter({ has: this.page.getByTestId('position-card-networks').filter({ hasText: network }) })
      .getByTestId('position-card-withdraw');

  cardSupply = () => locate(this.page, { testId: 'position-card-supply' }, restrictedPortfolioContract);

  repairContext(
    contractId:
      'restricted-limited-access' | 'restricted-product' | 'restricted-wallet-drawer' | 'restricted-portfolio'
  ) {
    const map = {
      'restricted-limited-access': restrictedLimitedAccessContract,
      'restricted-product': restrictedProductContract,
      'restricted-wallet-drawer': restrictedWalletDrawerContract,
      'restricted-portfolio': restrictedPortfolioContract
    } as const;
    return formatContractContext(map[contractId]);
  }
}
