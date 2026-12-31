import { getAddress } from 'viem';
import { PT_SUSDS_EXPIRY_SEC, PT_SUSDS_SLUG, pendleMarketPath } from '@/test/e2e/utils/pendleE2e';
import { cheatMintPtSusds, extendPtSusdsExpiry } from '@/test/e2e/utils/pendleOnChain';
import { claimedAccount } from '../complianceGate';
import { RestrictedRegionPage } from '../pages/RestrictedRegionPage';
import { SavingsPage } from '../pages/SavingsPage';
import { clearArmedPageClock, shiftPageClock } from '../pendingStore';

// The region lookup failed: Earn stays closed, the copy names no country, and
// the limited access modal does not open on its own.

describe('Restricted region — failed lookup', () => {
  afterEach(async () => {
    await clearArmedPageClock();
  });

  it('The copy says the region could not be verified and names no country', async () => {
    await shiftPageClock((PT_SUSDS_EXPIRY_SEC - 30 * 86_400) * 1000 - Date.now());
    const account = getAddress(await claimedAccount());
    await extendPtSusdsExpiry();
    await cheatMintPtSusds(account, '100');
    const region = new RestrictedRegionPage('unverified');
    await region.gotoConnected(pendleMarketPath(PT_SUSDS_SLUG));
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected(pendleMarketPath(PT_SUSDS_SLUG));
    await region.expectUnverifiedCopy();
    const body = (await region.bodyText()).replace(/[\u2018\u2019]/g, "'");
    if (
      !body.includes(
        'You can withdraw now at the current position value or claim the full amount at maturity'
      )
    ) {
      throw new Error('Fixed Yield unverified withdraw copy was missing');
    }
  });

  it('The limited access modal does not show on first page load', async () => {
    const region = new RestrictedRegionPage('unverified');
    await region.open('/earn');
    await region.expectModalStaysClosed();
  });

  it('Supply is restricted but withdrawing still works', async () => {
    const region = new RestrictedRegionPage('unverified');
    const savings = new SavingsPage();
    await region.gotoConnected('/earn/savings');
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected('/earn/savings');
    await region.expectWithdrawOnly();
    await region.expectNoSupply();
    await savings.withdraw('10');
  });
});
