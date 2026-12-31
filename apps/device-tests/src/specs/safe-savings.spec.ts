import { browser } from '@wdio/globals';
import { getAddress, isAddress, isAddressEqual, type Address } from 'viem';
import { usdsAddress } from '@/hooks';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { NetworkName } from '@/test/e2e/utils/constants';
import { deploySafe, SAFE_1_4_1 } from '@/test/e2e/utils/mockSafe';
import { setErc20Balance } from '@/test/e2e/utils/setBalance';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { SavingsPage } from '../pages/SavingsPage';
import {
  enableDeviceSafeMode,
  executeQueuedSafeTx,
  safeUnmockedRequests,
  switchSafeNetwork,
  waitForQueuedSafeTx
} from '../safeMode';

// APP-642: Savings as a Safe App. The same cases as the Playwright suite, on the
// device. A real 1-of-1 Safe on the forks; the device host queues each
// transaction and this process executes it.

const sanitize = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
};

const claimedOwner = async (): Promise<Address> => {
  const account = await browser.execute(
    (key: string) => sessionStorage.getItem(key),
    APPIUM_TEST_ACCOUNT_KEY
  );
  if (!account || !isAddress(account)) throw new Error('No claimed account');
  return getAddress(account);
};

const freshSafe = async (owner: Address, networks: NetworkName[]) => {
  try {
    return await deploySafe({ owners: [owner], saltNonce: BigInt(Date.now()), networks });
  } catch (error) {
    return sanitize(error);
  }
};

const fundSafe = async (safe: Address) => {
  try {
    await setErc20Balance(usdsAddress[TENDERLY_CHAIN_ID], '1', 18, NetworkName.mainnet, safe);
  } catch (error) {
    sanitize(error);
  }
};

const expectNoUnmocked = async () => {
  const missed = await safeUnmockedRequests();
  if (missed.length > 0) throw new Error(`Unmocked Safe requests: ${missed.join(', ')}`);
};

describe('Safe savings', () => {
  it('Supply and withdraw from Savings as a Safe App', async () => {
    const owner = await claimedOwner();
    const networks = [NetworkName.mainnet];
    // A fresh Safe per run: no allowance yet, so the supply is always an approve + supply batch.
    const safe = await freshSafe(owner, networks);
    await fundSafe(safe);
    await enableDeviceSafeMode({ safe, owners: [owner], network: NetworkName.mainnet, networks });

    const savings = new SavingsPage();
    await savings.gotoAsSafe();
    await savings.expectStaticNetwork();

    await savings.openSupplyModal();
    await savings.fillAmount('.02');
    await savings.reviewAndConfirm({ waitForSuccess: false });
    const supply = await waitForQueuedSafeTx();
    if (supply.operation !== 1) throw new Error(`Supply operation was ${supply.operation}`);
    if (!isAddressEqual(getAddress(supply.to), SAFE_1_4_1.multiSendCallOnly)) {
      throw new Error('Supply was not a multiSend batch');
    }
    if (supply.calls.length !== 2) throw new Error(`Supply batched ${supply.calls.length} calls`);
    await executeQueuedSafeTx(supply.safeTxHash);
    await savings.expectSuccess();

    await savings.openWithdrawModal();
    await savings.fillAmount('.01');
    await savings.reviewAndConfirm({ waitForSuccess: false });
    const withdraw = await waitForQueuedSafeTx();
    if (withdraw.operation !== 0) throw new Error(`Withdraw operation was ${withdraw.operation}`);
    if (withdraw.calls.length !== 1) throw new Error(`Withdraw sent ${withdraw.calls.length} calls`);
    if (BigInt(withdraw.nonce) !== BigInt(supply.nonce) + 1n) {
      throw new Error(`Withdraw nonce was ${withdraw.nonce}, after supply nonce ${supply.nonce}`);
    }
    await executeQueuedSafeTx(withdraw.safeTxHash);
    await savings.expectSuccess();

    await expectNoUnmocked();
  });

  it('A Safe App follows the network Safe{Wallet} opens it on', async () => {
    const owner = await claimedOwner();
    const networks = [NetworkName.mainnet, NetworkName.base];
    const safe = await freshSafe(owner, networks);
    await enableDeviceSafeMode({ safe, owners: [owner], network: NetworkName.mainnet, networks });

    const savings = new SavingsPage();
    await savings.gotoAsSafe();
    await savings.expectAppChain('Tenderly Mainnet');

    await switchSafeNetwork(NetworkName.base);
    await savings.expectSafeConnected();
    await savings.expectAppChain('Tenderly Base');

    await expectNoUnmocked();
  });
});
