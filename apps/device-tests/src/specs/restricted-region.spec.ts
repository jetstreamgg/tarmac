import { RestrictedRegionPage, EARN_PRODUCTS } from '../pages/RestrictedRegionPage';
import { useEmptyWallet } from '../emptyWallet';
import { clearArmedPageClock, shiftPageClock } from '../pendingStore';
import { PT_SUSDS_EXPIRY_SEC } from '@/test/e2e/utils/pendleE2e';

// A verified US visitor on the device: browse everything, supply to no Earn
// product, Stake / Convert / Bridge stay open. Withdrawals are in
// restricted-region-withdraw.spec.ts.

const pinPendleBeforeMaturity = () => shiftPageClock((PT_SUSDS_EXPIRY_SEC - 30 * 86_400) * 1000 - Date.now());

describe('Restricted region — US user', () => {
  afterEach(async () => {
    await clearArmedPageClock();
  });

  it('The limited access modal shows once, and not again after a reload', async () => {
    const region = new RestrictedRegionPage('us');
    await region.keepDismissalOnReload();
    await region.goto('/earn');
    await region.expectModal();
    await region.dismissModal();
    await region.goto('/convert');
    await region.expectModalStaysClosed();
    await region.gotoConnected('/earn/savings');
    await region.expectModalStaysClosed();
    await region.keepDismissalOnReload();
    await region.goto('/earn/savings');
    await region.expectModalStaysClosed();
  });

  for (const { name, path } of EARN_PRODUCTS) {
    it(`${name}: Connect wallet and no badge when no wallet is connected`, async () => {
      if (name === 'Fixed Yield') await pinPendleBeforeMaturity();
      const region = new RestrictedRegionPage('us');
      await region.open(path);
      await region.expectNoWallet();
    });

    it(`${name}: View only, US jurisdiction, and Learn more opens the modal`, async () => {
      if (name === 'Fixed Yield') await pinPendleBeforeMaturity();
      await useEmptyWallet();
      const region = new RestrictedRegionPage('us');
      await region.gotoConnected(path);
      await region.expectViewOnly();
      await region.expectJurisdictionUs();
      await region.expectLearnMoreOpensModal();
    });
  }

  it('Product pages show Withdraw only when the wallet has Earn positions', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/earn/savings');
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected('/earn/savings');
    await region.expectWithdrawOnly();
  });

  it('Portfolio shows products open to view when no wallet is connected', async () => {
    const region = new RestrictedRegionPage('us');
    await region.open('/portfolio');
    await region.expectPortfolioDisconnected();
  });

  it('Portfolio shows Earn products are view only when the wallet has no Earn positions', async () => {
    await useEmptyWallet();
    const region = new RestrictedRegionPage('us');
    // The first connect sends a wallet without a position from Portfolio to Earn.
    await region.gotoConnected('/convert');
    await region.openPortfolioFromNav();
    await region.expectPortfolioViewOnly();
  });

  it('Portfolio shows withdraw only when the wallet has a savings position', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/portfolio');
    await region.expectPortfolioWithdrawOnly();
  });

  it('Wallet drawer displays View only when the wallet has no Earn positions', async () => {
    await useEmptyWallet();
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/convert');
    await region.openWalletDrawer();
    await region.expectDrawerViewOnly();
  });

  it('Wallet drawer displays Withdraw only when the wallet has a savings position', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/convert');
    await region.openWalletDrawer();
    await region.expectDrawerWithdrawOnly();
  });

  it('There is no way to supply from Earn, the product pages, Portfolio or the wallet drawer', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/earn');
    await region.expectNoSupply();
    await region.gotoConnected('/earn/savings');
    await region.expectNoSupply();
    await region.gotoConnected('/portfolio');
    await region.expectNoSupply();
    await region.openWalletDrawer();
    await region.expectNoSupply();
  });

  it('No restriction and full access for Stake', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/stake');
    await region.expectNoRestrictionChrome();
    const body = await region.bodyText();
    if (!/Stake|Open/i.test(body)) throw new Error('Stake page did not open');
  });

  it('No restriction and full access for Upgrade', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/convert');
    await region.expectNoRestrictionChrome();
    if (!(await region.present('convert-card'))) throw new Error('Convert card did not appear');
  });

  it('No restriction and full access for Convert, including L2', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/convert');
    await region.switchChain('Tenderly Base');
    await region.expectNoRestrictionChrome();
    if (!(await region.present('convert-card'))) throw new Error('Convert card did not appear on Base');
  });

  it('No restriction and full access for Bridge', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/convert?tab=bridge');
    await region.expectNoRestrictionChrome();
    const body = await region.bodyText();
    if (!/Bridge/i.test(body)) throw new Error('Bridge did not open');
  });

  it('Connect toast says Earn is view only for a wallet without an Earn position', async () => {
    await useEmptyWallet();
    const region = new RestrictedRegionPage('us');
    await region.open('/earn/savings');
    await region.connect();
    await region.waitUntilLoaderGone();
    await region.expectToast('Wallet connected. Earn is view only');
  });

  it('Connect toast says Earn is withdraw only for a wallet with an Earn position', async () => {
    const region = new RestrictedRegionPage('us');
    await region.open('/earn/savings');
    await region.connect();
    await region.expectToast('Wallet connected. Earn is withdraw only');
  });
});
