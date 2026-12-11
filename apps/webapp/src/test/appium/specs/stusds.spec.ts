import { StUsdsPage } from '../pages/StUsdsPage';

// stUSDS on /earn/stusds. The same running cases as the Playwright suite.
// A dropped DevTools connection reloads the page and closes the supply dialog,
// so the flow returns to the product and reopens the dialog with the staged
// amount. The supply-and-withdraw case stays out until the fork has an oracle.

describe('stUSDS', () => {
  it('stUSDS product page renders chart and transactions', async () => {
    const stusds = new StUsdsPage();
    await stusds.gotoConnected();
    await stusds.expectReadOnlyShell();
  });

  it('Supply modal validates the amount before enabling Review', async () => {
    const stusds = new StUsdsPage();
    await stusds.gotoConnected();
    await stusds.openSupplyModal();

    await stusds.expectReviewDisabled();

    await stusds.fillAmount('999999999');
    await stusds.expectAmountError('Insufficient balance');
    await stusds.expectReviewDisabled();
  });
});
