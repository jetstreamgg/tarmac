import { RestrictedRegionPage, EARN_PRODUCTS } from '../pages/RestrictedRegionPage';
import { clearArmedPageClock, shiftPageClock } from '../pendingStore';
import { PT_SUSDS_EXPIRY_SEC } from '@/test/e2e/utils/pendleE2e';

// Eligibility is the same modal in every region: product About, footer, tabs,
// and the three ways to close it.

const pinPendleBeforeMaturity = () => shiftPageClock((PT_SUSDS_EXPIRY_SEC - 30 * 86_400) * 1000 - Date.now());

const MODES = ['us', 'unverified', 'full'] as const;

describe('Eligibility modal', () => {
  afterEach(async () => {
    await clearArmedPageClock();
  });

  for (const mode of MODES) {
    for (const { name, path } of EARN_PRODUCTS) {
      it(`${mode}: ${name} Eligibility opens on General and tabs match the copy`, async () => {
        if (name === 'Fixed Yield') await pinPendleBeforeMaturity();
        const region = new RestrictedRegionPage(mode);
        await region.gotoConnected(path);
        if (name !== 'Savings') await region.switchChain('Tenderly Mainnet');
        await region.gotoConnected(path);
        await region.openProductEligibility();
        await region.expectEligibilityGeneral();
        await region.switchEligibilityTab('US');
        await region.expectEligibilityTabCopy('unavailable to anyone located', false);
        await region.switchEligibilityTab('UK');
        await region.expectEligibilityTabCopy('United Kingdom', false);
        await region.switchEligibilityTab('Sanctioned');
        await region.expectEligibilityTabCopy('sanctioned country', false);
        await region.closeEligibilityWithX();
        await region.openProductEligibility();
        await region.expectEligibilityGeneral();
        await region.closeEligibilityWithEscape();
        await region.openProductEligibility();
        await region.closeEligibilityOutside();
      });
    }

    it(`${mode}: footer Eligibility on Stake and Convert opens the same modal`, async () => {
      const region = new RestrictedRegionPage(mode);
      await region.gotoConnected('/stake');
      await region.openFooterEligibility();
      await region.expectEligibilityGeneral();
      await region.closeEligibilityWithX();
      await region.gotoConnected('/convert');
      await region.openFooterEligibility();
      await region.expectEligibilityGeneral();
      await region.closeEligibilityWithX();
    });
  }
});
