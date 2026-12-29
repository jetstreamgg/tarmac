import { browser } from '@wdio/globals';
import { getAddress, isAddress, type Address } from 'viem';
import { stageUrns } from '@/test/e2e/utils/stakeOnChain';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { StakePage } from '../pages/StakePage';

// Phone presentation of the stake takeover, overview, and positions list.
// The same running cases as the Playwright suite. The cookie is seeded before
// each load so the banner does not cover the footer. A dropped DevTools
// connection reloads logged out, and the flow opens /stake and connects again.
// The activity-filter checks in the Playwright file are commented out.

const E18 = '0'.repeat(18);
const urn = (index: number, sky: string, usds: string) => ({
  index,
  skyLocked: sky + E18,
  usdsDebt: usds + E18,
  barks: [],
  locks: [{ blockTimestamp: String(Math.floor(Date.now() / 1000) - 2100) }],
  frees: [],
  draws: [],
  wipes: []
});

const claimedAccount = async (): Promise<Address> => {
  const account = await browser.execute(
    (key: string) => sessionStorage.getItem(key),
    APPIUM_TEST_ACCOUNT_KEY
  );
  if (!account || !isAddress(account)) throw new Error('No claimed account');
  return getAddress(account);
};

describe('Stake mobile', () => {
  it('mobile takeover renders the full-overlay comp presentation', async () => {
    const stake = new StakePage();
    await stake.prepareMobile();
    await stake.gotoConnected();
    await stake.expectMobileTakeover();
  });

  it('percent chips and optional-card collapse work at the phone tier', async () => {
    const stake = new StakePage();
    await stake.prepareMobile();
    await stake.gotoConnected();
    await stake.expectMobilePercentChips();
  });

  it('overview tab leads with the promo card at the phone tier', async () => {
    const stake = new StakePage();
    await stake.prepareMobile();
    await stake.gotoConnected();
    await stake.expectMobileOverview();
  });

  it('populated positions tab stacks per the mobile comp', async () => {
    const account = await claimedAccount();
    try {
      await stageUrns(account, [
        { sky: 700_550n, usds: 30_000n },
        { sky: 780_212n, usds: 30_000n },
        { sky: 50_000n },
        { sky: 27_127n },
        { sky: 0n }
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
    }
    const stake = new StakePage();
    await stake.publishPositionIndex([
      urn(0, '700550', '30000'),
      urn(1, '780212', '30000'),
      urn(2, '50000', '0'),
      urn(3, '27127', '0'),
      urn(4, '0', '0')
    ]);
    await stake.prepareMobile();
    await stake.gotoConnected();
    await stake.expectMobilePositions();
  });

  it('opens a stake + borrow + delegate position end-to-end on mobile', async () => {
    const stake = new StakePage();
    await stake.prepareMobile();
    await stake.gotoConnected();
    await stake.expectMobilePositionOpened();
  });
});
