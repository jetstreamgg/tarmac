import { SavingsPage } from '../pages/SavingsPage';

// Mainnet savings on /earn/savings. The same cases as the Playwright suite, on
// the device. A dropped DevTools connection reloads the savings URL, geo override
// included, and reopens the supply or withdraw dialog with the amount and origin
// that were already entered.

describe('Mainnet savings', () => {
  it('Savings product page renders the chart, details and transactions', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.expectReadOnlyShell();
  });

  it('Supply modal validates the amount before enabling Supply', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.openSupplyModal();
    await savings.expectReviewDisabled();

    await savings.fillAmount('999999999');
    await savings.expectAmountError('Insufficient balance');
    await savings.expectReviewDisabled();

    await savings.fillAmount('10');
    await savings.expectNoAmountError();
    await savings.expectSupplyRow();
    await savings.expectReviewEnabled();
  });

  it('Max fills the full wallet balance', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.openSupplyModal();
    const maxValue = await savings.fillMax();
    if (!(maxValue > 0)) throw new Error(`Max amount was ${maxValue}`);
  });

  it('Supplies USDS and withdraws it back', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.supply('10');
    await savings.expectPositionCard();
    await savings.withdraw('9');
  });

  it('Supplies DAI through the upgrade-and-supply bundle', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.supply('10', 'DAI');
  });
});
