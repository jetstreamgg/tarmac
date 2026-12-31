import { SavingsPage } from '../pages/SavingsPage';

// Arbitrum savings. The same cases as the Playwright suite, on the device.

describe('Arbitrum savings tests', () => {
  it('Go to arbitrum Savings, deposit usds and usdc, withdraw usdc and usds', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Arbitrum');

    await savings.supply('10');
    await savings.supply('10', 'USDC');
    await savings.withdraw('10', 'USDC');
    await savings.withdraw('9');
  });

  it('Batch - Go to arbitrum Savings and perform a batch deposit and a batch withdrawal', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Arbitrum');

    await savings.supply('10');
    await savings.withdraw('9');
  });
});
