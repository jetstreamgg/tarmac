import { SavingsPage } from '../pages/SavingsPage';
import { batchSimulationCount, setBatchSimulation, walletMethods } from '../pageRpc';

// Batch pre-send simulation. The same cases as the Playwright suite, on the device.
// A mainnet savings supply is the bundle. The mock wallet advertises EIP-5792 batching.

describe('Batch simulation before send', () => {
  it('a bundle that simulates clean is sent to the wallet as one batch', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.supply('2');

    const simulations = await batchSimulationCount();
    const wallet = await walletMethods();
    if (simulations < 1) throw new Error('The batch was not simulated');
    if (!wallet.includes('wallet_sendCalls')) throw new Error(`Wallet methods were ${wallet.join(', ')}`);
    if (wallet.includes('eth_sendTransaction'))
      throw new Error('The bundle was sent as separate transactions');
  });

  it('a bundle that reverts in simulation blocks the flow and never reaches the wallet', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await setBatchSimulation({ action: 'revert', reason: 'Test: simulated revert' });
    await savings.openSupplyModal();
    await savings.fillAmount('2');
    await savings.expectReviewBlocked('The transaction would fail with "Test: simulated revert".');

    const wallet = await walletMethods();
    if (wallet.includes('wallet_sendCalls') || wallet.includes('eth_sendTransaction')) {
      throw new Error(`The wallet was asked to send: ${wallet.join(', ')}`);
    }
  });

  it('an RPC that cannot simulate a bundle falls back to the sequential flow', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await setBatchSimulation({ action: 'unsupported' });
    await savings.supply('2');

    const wallet = await walletMethods();
    if (wallet.includes('wallet_sendCalls')) throw new Error('The bundle was still sent as one batch');
    if (!wallet.includes('eth_sendTransaction')) throw new Error(`Wallet methods were ${wallet.join(', ')}`);
  });
});
