import { StakePage } from '../pages/StakePage';

// The manage sheet's withdraw and repay paths. The same cases as the
// Playwright suite, on the device. A full repay leaves the borrow card
// optional. A full withdraw empties the urn.

const BORROW_SPEC_SKY = '25000000';

describe('Unstake and repay', () => {
  it('repays all debt and the position lands in the no-debt state', async () => {
    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.openPosition({ sky: BORROW_SPEC_SKY, usds: '38000' });

    await stake.deepLink('flow=manage&urn_index=0&stake_tab=free');
    await stake.expectManageTakeover();
    await stake.expectRepayMode();
    await stake.repayMax();
    await stake.confirmManage();

    await stake.openManage(0);
    await stake.expectBorrowToggle();
  });

  it('withdraws the full stake and the position goes inactive with a reopen CTA', async () => {
    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.openPosition({ sky: '2400000' });

    await stake.openManage(0);
    await stake.withdrawMode();
    await stake.expectWithdrawMode();
    await stake.withdrawAll();
    await stake.confirmManage();

    await stake.gotoManage(0);
    await stake.expectInactivePosition();
  });
});
