import { browser } from '@wdio/globals';
import { getAddress, isAddress, isAddressEqual, parseUnits, type Address } from 'viem';
import {
  L1_USDC,
  MESSAGE_TRANSMITTER_V2,
  TOKEN_MESSENGER_V2,
  USDS_PSM_WRAPPER,
  cctpL2Contracts
} from '@/modules/bridge/adapters/cctp/contracts';
import { enableCctpTestAttester } from '@/test/e2e/utils/cctpAttester';
import { NetworkName } from '@/test/e2e/utils/constants';
import { deploySafe } from '@/test/e2e/utils/mockSafe';
import { setErc20Balance } from '@/test/e2e/utils/setBalance';
import { l1AccountState } from '@/test/e2e/utils/bridgeRelay';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { keepPendingBridgesOnLoad, awaitDepositTxHash } from '../pendingStore';
import { BridgePage } from '../pages/BridgePage';
import {
  enableDeviceSafeMode,
  executeQueuedSafeTx,
  keptCctpSwaps,
  queuedSafeTxs,
  safeUnmockedRequests,
  switchSafeNetwork,
  waitForQueuedSafeTx
} from '../safeMode';

// APP-614: CCTP from a real Safe on Base. A Safe sends every leg as its own Safe tx.
// The device host queues them; this process executes each one on the fork.

const AMOUNT = '2';
const DELIVERED = parseUnits(AMOUNT, 18);
const BASE = cctpL2Contracts('base');

const claimedOwner = async (): Promise<Address> => {
  const account = await browser.execute(
    (key: string) => sessionStorage.getItem(key),
    APPIUM_TEST_ACCOUNT_KEY
  );
  if (!account || !isAddress(account)) throw new Error('No claimed account');
  return getAddress(account);
};

const freshSafe = async (owner: Address, networks: NetworkName[]) => {
  const safe = await deploySafe({ owners: [owner], saltNonce: BigInt(Date.now()), networks });
  await setErc20Balance(BASE.usds, '5', 18, NetworkName.base, safe);
  return safe;
};

const executeNext = async (to: Address) => {
  const tx = await waitForQueuedSafeTx();
  if (tx.operation !== 0) throw new Error(`Safe tx operation was ${tx.operation}`);
  if (!isAddressEqual(getAddress(tx.to), to)) throw new Error('Safe tx was sent to the wrong contract');
  return executeQueuedSafeTx(tx.safeTxHash);
};

const waitForCardText = async (bridge: BridgePage, fragment: string) => {
  await browser.waitUntil(async () => (await bridge.cardText('Ethereum')).includes(fragment), {
    timeout: 30_000,
    interval: 500,
    timeoutMsg: `Ethereum card did not say "${fragment}"`
  });
};

const openReviewAsSafe = async (bridge: BridgePage) => {
  await bridge.gotoAsSafe();
  const tag = await bridge.elementTag('bridge-from-network');
  if (tag !== 'SPAN') throw new Error(`Source network was a ${tag}`);
  if (!(await bridge.text('bridge-to-network')).includes('Ethereum')) {
    throw new Error('Destination was not Ethereum');
  }
  await bridge.openReview(AMOUNT);
  await bridge.expectCctpReview();
  if (
    !(await bridge.text('bridge-modal-safe-queue')).includes(
      "Sign and execute every one of them in your Safe's queue."
    )
  ) {
    throw new Error('Review did not say the legs are queued in the Safe');
  }
  if (!(await bridge.text('bridge-modal-contract-wallet')).includes('smart contract wallet')) {
    throw new Error('Review did not say this is a smart contract wallet');
  }
  if (!(await bridge.confirmDisabled()))
    throw new Error('Confirm was enabled before the owner confirmed control');
  await bridge.clickContaining('bridge-modal-contract-wallet', 'I control this address on Ethereum');
  await bridge.waitForConfirm();
};

describe('Bridge: CCTP from a Safe', () => {
  it('A Safe on Base queues each leg on its own, and claims the USDS on Ethereum once switched there', async () => {
    await enableCctpTestAttester();
    const owner = await claimedOwner();
    const networks = [NetworkName.mainnet, NetworkName.base];
    const safe = await freshSafe(owner, networks);
    await keepPendingBridgesOnLoad();
    await enableDeviceSafeMode({ safe, owners: [owner], network: NetworkName.base, networks });
    const before = (await l1AccountState(safe)).usds;
    const bridge = new BridgePage();
    await openReviewAsSafe(bridge);
    await bridge.confirm();

    await executeNext(BASE.usds);
    await executeNext(BASE.psm3);
    if ((await keptCctpSwaps()).length !== 0) throw new Error('A swap was kept for the Safe');
    await executeNext(BASE.usdc);
    const burn = await waitForQueuedSafeTx();
    if (!isAddressEqual(getAddress(burn.to), TOKEN_MESSENGER_V2)) throw new Error('The burn was not queued');
    await waitForCardText(bridge, 'Awaiting signatures');
    const txHash = await executeQueuedSafeTx(burn.safeTxHash);

    await browser.waitUntil(async () => (await awaitDepositTxHash('ethereum')) === txHash, {
      timeout: 60_000,
      timeoutMsg: 'The card did not follow the burn hash'
    });
    await bridge.expectCardStatus('Ethereum', 'Pending', 60_000);
    if ((await keptCctpSwaps()).length !== 0) throw new Error('A swap was kept after the burn');
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    if (!(await bridge.cardText('Ethereum')).includes('Switch your Safe to Ethereum to continue.')) {
      throw new Error('The card did not ask to switch the Safe');
    }

    await switchSafeNetwork(NetworkName.mainnet);
    await bridge.expectSafeConnected();
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await bridge.clickCardAction('Ethereum');
    await executeNext(MESSAGE_TRANSMITTER_V2);
    await executeNext(L1_USDC);
    await executeNext(USDS_PSM_WRAPPER);
    await browser.waitUntil(async () => (await l1AccountState(safe)).usds - before === DELIVERED, {
      timeout: 30_000,
      interval: 1_000,
      timeoutMsg: 'Ethereum USDS did not increase by 2'
    });
    await bridge.expectEthereumCardGone();
    if ((await queuedSafeTxs()).length !== 0) throw new Error('A Safe tx stayed queued');
    if ((await safeUnmockedRequests()).length !== 0)
      throw new Error('The Safe host was asked for something it does not answer');
  });

  it('A Safe whose burn is still queued after a reload gets no Continue card, and the card follows the burn once it executes', async () => {
    const owner = await claimedOwner();
    const networks = [NetworkName.mainnet, NetworkName.base];
    const safe = await freshSafe(owner, networks);
    await keepPendingBridgesOnLoad();
    await enableDeviceSafeMode({ safe, owners: [owner], network: NetworkName.base, networks });
    const bridge = new BridgePage();
    await openReviewAsSafe(bridge);
    await bridge.confirm();

    await executeNext(BASE.usds);
    await executeNext(BASE.psm3);
    await executeNext(BASE.usdc);
    const burn = await waitForQueuedSafeTx();
    if (!isAddressEqual(getAddress(burn.to), TOKEN_MESSENGER_V2)) throw new Error('The burn was not queued');

    await bridge.reload();
    await waitForCardText(bridge, 'Awaiting signatures');
    if ((await bridge.count('continue-bridge-card')) !== 0) throw new Error('A Continue card was offered');
    if ((await keptCctpSwaps()).length !== 0) throw new Error('A swap was kept for the Safe');

    const txHash = await executeQueuedSafeTx(burn.safeTxHash);
    await browser.waitUntil(async () => (await awaitDepositTxHash('ethereum')) === txHash, {
      timeout: 90_000,
      timeoutMsg: 'The card did not follow the burn hash'
    });
    await bridge.expectCardStatus('Ethereum', 'Pending', 60_000);
    if ((await bridge.count('continue-bridge-card')) !== 0)
      throw new Error('A Continue card appeared after the burn');
    if ((await safeUnmockedRequests()).length !== 0)
      throw new Error('The Safe host was asked for something it does not answer');
  });

  it('A Safe missing on Ethereum needs a recipient, who is warned to claim there', async () => {
    const owner = await claimedOwner();
    const safe = await freshSafe(owner, [NetworkName.base]);
    await enableDeviceSafeMode({
      safe,
      owners: [owner],
      network: NetworkName.base,
      networks: [NetworkName.base]
    });
    const bridge = new BridgePage();
    await bridge.gotoAsSafe();
    if (!(await bridge.text('bridge-to-network')).includes('Ethereum')) {
      throw new Error('Destination was not Ethereum');
    }

    await bridge.fillAmount(AMOUNT);
    let hint = '';
    await browser
      .waitUntil(
        async () => {
          hint = await bridge.text('bridge-recipient-hint');
          return hint.includes('Your Safe is not deployed on the destination network');
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`Recipient hint was "${hint}"`);
      });
    if (!(await bridge.controlDisabled('bridge-review-cta')))
      throw new Error('Review was enabled without a recipient');

    await bridge.setRecipient(owner);
    await bridge.clickTestId('bridge-recipient-save');
    if ((await bridge.count('bridge-recipient-hint')) !== 0) throw new Error('The recipient hint stayed');
    await browser.waitUntil(async () => !(await bridge.controlDisabled('bridge-review-cta')), {
      timeout: 30_000,
      timeoutMsg: 'Review stayed disabled after a recipient was saved'
    });
    await bridge.clickTestId('bridge-review-cta');
    if (!(await bridge.text('bridge-modal-review'))) throw new Error('Review did not open');
    if (
      !(await bridge.text('bridge-modal-recipient-warning')).includes(
        'must claim this on Ethereum from a wallet they control'
      )
    ) {
      throw new Error('Review did not warn the recipient to claim');
    }
    if (!(await bridge.text('bridge-modal-safe-queue')))
      throw new Error('Review did not mention the Safe queue');
    if ((await bridge.count('bridge-modal-contract-wallet')) !== 0) {
      throw new Error('Review asked the Safe to confirm control of the recipient');
    }
    await bridge.waitForConfirm();
    if ((await queuedSafeTxs()).length !== 0) throw new Error('A Safe tx was queued');
    if ((await safeUnmockedRequests()).length !== 0)
      throw new Error('The Safe host was asked for something it does not answer');
  });
});
