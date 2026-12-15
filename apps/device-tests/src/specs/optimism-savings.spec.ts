import { SavingsPage } from '../pages/SavingsPage';

// Optimism savings. The same cases as the Playwright suite, on the device.
// A dropped DevTools connection reopens the supply or withdraw dialog.

describe('Optimism savings tests', () => {
  it('Go to optimism Savings, deposit usds and usdc, withdraw usdc and usds', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Optimism');

    await savings.supply('10');
    await savings.supply('10', 'USDC');
    await savings.withdraw('10', 'USDC');
    await savings.withdraw('9');
  });

  it('Batch - Go to optimism Savings and perform a batch deposit and a batch withdrawal', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Optimism');

    await savings.supply('10');
    await savings.withdraw('9');
  });
});
