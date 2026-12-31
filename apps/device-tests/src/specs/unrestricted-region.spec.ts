import { browser } from '@wdio/globals';
import { RestrictedRegionPage, EARN_PRODUCTS } from '../pages/RestrictedRegionPage';
import { SavingsPage } from '../pages/SavingsPage';
import { clearArmedPageClock, shiftPageClock } from '../pendingStore';
import { PT_SUSDS_EXPIRY_SEC } from '@/test/e2e/utils/pendleE2e';

// An unrestricted visitor: no restriction chrome, and Supply stays available.

const pinPendleBeforeMaturity = () => shiftPageClock((PT_SUSDS_EXPIRY_SEC - 30 * 86_400) * 1000 - Date.now());

describe('Unrestricted region', () => {
  afterEach(async () => {
    await clearArmedPageClock();
  });

  it('No restriction badges, banners or modal', async () => {
    const region = new RestrictedRegionPage('full');
    await region.open('/earn');
    await region.expectNoRestrictionChrome();
    await region.gotoConnected('/earn/savings');
    await region.expectNoRestrictionChrome();
    await region.gotoConnected('/portfolio');
    await region.expectNoRestrictionChrome();
  });

  it('Supply and withdraw in Savings', async () => {
    const region = new RestrictedRegionPage('full');
    const savings = new SavingsPage();
    await region.gotoConnected('/earn/savings');
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected('/earn/savings');
    await savings.supply('10');
    await savings.withdraw('9');
  });

  for (const { name, path } of EARN_PRODUCTS) {
    it(`${name}: Supply is available with a wallet connected`, async () => {
      if (name === 'Fixed Yield') await pinPendleBeforeMaturity();
      const region = new RestrictedRegionPage('full');
      await region.gotoConnected(path);
      if (name !== 'Savings') await region.switchChain('Tenderly Mainnet');
      await region.gotoConnected(path);
      await region.expectSupplyPresent();
    });
  }

  it('Clicking Supply with no wallet continues after connecting', async () => {
    const region = new RestrictedRegionPage('full');
    await region.open('/earn/savings');
    await region.expectSupplyPresent();
    await region.openWithdraw('savings-supply-cta');
    await region.expectToast('Connect a wallet');
    await region.connect();
    await region.waitUntilLoaderGone();
    await browser.waitUntil(async () => (await region.bodyText()).includes('Supply to Sky Savings'), {
      timeout: 30_000,
      interval: 300,
      timeoutMsg: 'Supply did not resume after connect'
    });
  });
});
