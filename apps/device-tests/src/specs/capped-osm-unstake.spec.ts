import { parseUnits } from 'viem';
import {
  getOsmSpotPrice,
  restoreOsmSpotPrice,
  triggerCappedOsmError
} from '@/test/e2e/utils/setOsmSpotPrice';
import { updateStakeModuleDebtCeiling } from '@/test/e2e/utils/updateStakeDebtCeiling';
import { StakePage } from '../pages/StakePage';

// The manage sheet blocks a withdraw that would push the liquidation price
// above the capped OSM SKY price. The same case as the Playwright suite, on
// the device. The trigger rewrites the ilk's spot, so the original is put back
// when the case ends.

const BORROW_SPEC_SKY = '25000000';
const ILK = 'LSEV2-SKY-A';

const sanitize = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
};

describe('Capped OSM SKY Price - Unstake Blocking', () => {
  let originalSpot: bigint | undefined;

  afterEach(async () => {
    if (originalSpot === undefined) return;
    const spot = originalSpot;
    originalSpot = undefined;
    try {
      await restoreOsmSpotPrice(ILK, spot);
    } catch (error) {
      sanitize(error);
    }
  });

  it('should block unstake when liquidation price exceeds capped OSM price', async () => {
    try {
      await updateStakeModuleDebtCeiling(parseUnits('1000000000', 45));
    } catch (error) {
      sanitize(error);
    }

    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.openPosition({ sky: BORROW_SPEC_SKY, usds: '38000' });

    await stake.openManage(0);
    await stake.withdrawMode();
    await stake.fillManageStake('100000');
    await stake.expectManageWithdrawAllowed();

    try {
      originalSpot = (await getOsmSpotPrice(ILK)).spot;
      await triggerCappedOsmError(ILK);
    } catch (error) {
      sanitize(error);
    }

    // A document load, so the sheet reads the new spot. Staying on /stake
    // would keep the manage flow mounted on the old price.
    await stake.reloadConnected();
    await stake.openManage(0);
    await stake.withdrawMode();
    await stake.fillManageStake('100000');
    await stake.expectManageWithdrawBlocked('would liquidate your position');
  });
});
