import { SPK_REWARD_CONTRACT } from '@/test/e2e/utils/rewardsE2e';
import { RewardsPage } from '../pages/RewardsPage';
import { SavingsPage } from '../pages/SavingsPage';
import { setSendRules } from '../pageRpc';

// Sequential supply on /earn/savings and /earn/rewards. Bundling is turned off
// after connect, because a reload clears the saved setting. The supply after
// an approve is rejected by letting approve calldata through and aborting the
// action. A dropped DevTools connection turns bundling back on and closes the
// dialog, so the flow switches bundling off and opens the dialog again.

const APPROVE = '0x095ea7b3';

const rejectAction = () => setSendRules([{ action: 'abort', passDataPrefix: APPROVE }]);

describe('Sequential transactions — Savings supply', () => {
  afterEach(async () => {
    await setSendRules([]);
  });

  it('Sequential: supply USDS completes successfully in two steps', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.beginSequential();
    const before = await savings.positionAmount();

    await savings.openSupplyModal();
    await savings.fillAmount('2');
    await savings.reviewAndConfirmSequential();
    await savings.expectApproveStep();
    await savings.expectFlowCompleted();
    await savings.expectPositionDelta(before, 2);
  });

  it('Sequential stale-state regression: changed amount is used after step-2 rejection, close and reopen', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.beginSequential();
    const before = await savings.positionAmount();

    await savings.openSupplyModal();
    await savings.fillAmount('3');
    await rejectAction();
    await savings.reviewAndConfirmSequential();
    await savings.expectRejectedStep();
    await savings.closeTransactionModal();

    await setSendRules([]);
    await savings.openSupplyModal();
    await savings.fillAmount('5');
    await savings.reviewAndConfirmSequential();
    await savings.expectFlowCompleted();
    await savings.expectPositionDelta(before, 5);
  });
});

describe('Sequential transactions — Rewards supply', () => {
  afterEach(async () => {
    await setSendRules([]);
  });

  it('Sequential: supply USDS to rewards completes successfully in two steps', async () => {
    const rewards = new RewardsPage();
    await rewards.gotoConnected(SPK_REWARD_CONTRACT);
    await rewards.beginSequential();
    const before = await rewards.positionAmount();

    await rewards.openSupplyModal();
    await rewards.fillAmount('2');
    await rewards.reviewAndConfirmSequential();
    await rewards.expectFlowCompleted();
    await rewards.expectPositionDelta(before, 2);
  });

  it('Sequential stale-state regression: changed amount is used after step-2 rejection, close and reopen', async () => {
    const rewards = new RewardsPage();
    await rewards.gotoConnected(SPK_REWARD_CONTRACT);
    await rewards.beginSequential();
    const before = await rewards.positionAmount();

    await rewards.openSupplyModal();
    await rewards.fillAmount('3');
    await rejectAction();
    await rewards.reviewAndConfirmSequential();
    await rewards.expectRejectedStep();
    await rewards.closeTransactionModal();

    await setSendRules([]);
    await rewards.openSupplyModal();
    await rewards.fillAmount('7');
    await rewards.reviewAndConfirmSequential();
    await rewards.expectFlowCompleted();
    await rewards.expectPositionDelta(before, 7);
  });
});
