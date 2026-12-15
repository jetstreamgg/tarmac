import { SPK_REWARD_CONTRACT } from '@/test/e2e/utils/rewardsE2e';
import { RewardsPage } from '../pages/RewardsPage';

// SPK farm rewards on /earn/rewards/:contract. The same cases as the Playwright
// suite, on the device. Rewards is mainnet-only.

describe('Rewards', () => {
  it('SPK rewards product page renders the chart and transactions', async () => {
    const rewards = new RewardsPage();
    await rewards.gotoConnected(SPK_REWARD_CONTRACT);
    await rewards.expectReadOnlyShell();
  });

  it('Supply modal validates the amount before enabling Review', async () => {
    const rewards = new RewardsPage();
    await rewards.gotoConnected(SPK_REWARD_CONTRACT);
    await rewards.openSupplyModal();

    await rewards.expectReviewDisabled();

    await rewards.fillAmount('999999999');
    await rewards.expectAmountError('Insufficient balance');
    await rewards.expectReviewDisabled();

    await rewards.fillAmount('10');
    await rewards.expectAmountError(null);
    await rewards.expectSupplyRow();
    await rewards.expectReviewEnabled();
  });

  it('Max fills the full wallet balance', async () => {
    const rewards = new RewardsPage();
    await rewards.gotoConnected(SPK_REWARD_CONTRACT);
    await rewards.openSupplyModal();
    await rewards.fillMax();
  });

  it('Supplies USDS to SPK Rewards and withdraws it back', async () => {
    const rewards = new RewardsPage();
    await rewards.gotoConnected(SPK_REWARD_CONTRACT);

    await rewards.openSupplyModal();
    await rewards.fillAmount('10');
    await rewards.reviewAndConfirm();

    await rewards.expectPosition();

    await rewards.openWithdrawModal();
    await rewards.fillAmount('9');
    await rewards.reviewAndConfirm();
  });
});
