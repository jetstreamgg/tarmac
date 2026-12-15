import { usdsAddress } from '@/hooks';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { NetworkName } from '@/test/e2e/utils/constants';
import { setErc20Balance } from '@/test/e2e/utils/setBalance';
import { claimedAccount } from '../complianceGate';
import { SavingsPage } from '../pages/SavingsPage';

// Mainnet savings on a pool account. The same cases as the Playwright suite, on
// the device. A dropped DevTools connection reloads the savings URL, geo override
// included, and the command runs again on that page.

const setMainnetUsds = async (amount: string, account: string) => {
  try {
    await setErc20Balance(usdsAddress[TENDERLY_CHAIN_ID], amount, 18, NetworkName.mainnet, account);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
  }
};

describe('Mainnet savings parallel', () => {
  it('Supply and withdraw from Savings - Parallel Safe', async () => {
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.supply('.02');
    await savings.withdraw('.01');
  });

  it('Balance isolation - parallel workers see unique wallet balances', async () => {
    const account = await claimedAccount();
    const uniqueBalance = 100 + parseInt(account.slice(-2), 16);
    await setMainnetUsds(uniqueBalance.toString(), account);

    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Mainnet');
    await savings.openSupplyModal();
    const maxValue = await savings.fillMax();
    if (!(maxValue > 0)) throw new Error(`Max amount was ${maxValue}`);
    if (maxValue > uniqueBalance + 1) {
      throw new Error(`Max amount ${maxValue} was above this account's ${uniqueBalance} USDS`);
    }
  });
});
