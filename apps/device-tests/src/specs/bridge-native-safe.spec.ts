import { browser } from '@wdio/globals';
import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddress,
  isAddressEqual,
  parseUnits,
  type Address
} from 'viem';
import { skyL1TokenGatewayImplementationAbi, usdsAddress } from '@/hooks/generated';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import {
  ARBITRUM_DEPOSIT,
  L1_USDS,
  l1DepositBridge
} from '@/modules/bridge/adapters/nativeDeposit/contracts';
import { relayArbitrumDeposit } from '@/test/e2e/utils/arbitrumShim';
import { watchDeposit } from '@/test/e2e/utils/bridgeFunds';
import { relayOpStackDeposit } from '@/test/e2e/utils/bridgeRelay';
import { NetworkName } from '@/test/e2e/utils/constants';
import { addSafeOwner, deploySafe } from '@/test/e2e/utils/mockSafe';
import { setErc20Balance, setEthBalance } from '@/test/e2e/utils/setBalance';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { BridgePage } from '../pages/BridgePage';
import { enableArbitrumShim, publishArbitrumReceipt } from '../pageRpc';
import {
  enableDeviceSafeMode,
  executeQueuedSafeTx,
  failSafeInfoOn,
  queuedSafeTxs,
  safeUnmockedRequests,
  waitForQueuedSafeTx
} from '../safeMode';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';

// APP-643: Ethereum to L2 native deposits from a real Safe on the forks, as a Safe App.

const AMOUNT = parseUnits('1', 18);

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
    const safe = await deploySafe({ owners: [owner], saltNonce: BigInt(Date.now()), networks });
    await setErc20Balance(usdsAddress[TENDERLY_CHAIN_ID], '5', 18, NetworkName.mainnet, safe);
    return safe;
  } catch (error) {
    return sanitize(error);
  }
};

const takeQueued = async (to: Address) => {
  const tx = await waitForQueuedSafeTx();
  if (tx.operation !== 0) throw new Error(`Safe tx operation was ${tx.operation}`);
  if (!isAddressEqual(getAddress(tx.to), to)) throw new Error('Safe tx was sent to the wrong contract');
  return tx;
};

const expectHint = async (bridge: BridgePage, fragment: string) => {
  let hint = '';
  await browser
    .waitUntil(
      async () => {
        hint = await bridge.text('bridge-recipient-hint');
        return hint.includes(fragment);
      },
      { timeout: 30_000, interval: 500 }
    )
    .catch(() => {
      throw new Error(`Recipient hint was "${hint}"`);
    });
};

const openOnEthereum = async (bridge: BridgePage) => {
  await bridge.gotoAsSafe();
  const tag = await bridge.elementTag('bridge-from-network');
  if (tag !== 'SPAN') throw new Error(`Source network was a ${tag}`);
};

describe('Bridge: native deposits from a Safe', () => {
  it('A Safe on both networks queues the approve and the deposit, and the card follows them to Arrived', async () => {
    const owner = await claimedOwner();
    const networks = [NetworkName.mainnet, NetworkName.base];
    const safe = await freshSafe(owner, networks);
    await enableDeviceSafeMode({ safe, owners: [owner], network: NetworkName.mainnet, networks });
    const bridge = new BridgePage();
    await openOnEthereum(bridge);
    await bridge.selectDestination('base');
    if ((await bridge.count('bridge-recipient-hint')) !== 0) throw new Error('A recipient was required');
    const funds = await watchDeposit({ to: 'base', sender: safe });

    await bridge.openReview('1');
    await bridge.confirm();

    const approve = await takeQueued(L1_USDS);
    if (
      approve.data !==
      encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [l1DepositBridge('base'), AMOUNT] })
    ) {
      throw new Error('The approve was not exactly 1 USDS for the Base deposit bridge');
    }
    await executeQueuedSafeTx(approve.safeTxHash);

    const deposit = await takeQueued(l1DepositBridge('base'));
    if (BigInt(deposit.nonce) !== BigInt(approve.nonce) + 1n)
      throw new Error('The deposit nonce did not follow the approve');
    await browser.waitUntil(async () => (await bridge.cardText('Base')).includes('Awaiting signatures'), {
      timeout: 30_000,
      timeoutMsg: 'The card did not wait for signatures'
    });
    const txHash = await executeQueuedSafeTx(deposit.safeTxHash);
    await bridge.expectCardStatus('Base', 'Pending', 60_000);
    let card = '';
    await browser
      .waitUntil(
        async () => {
          card = await bridge.cardText('Base');
          return !card.includes('Awaiting signatures');
        },
        { timeout: 30_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`The card still waited for signatures: ${card}`);
      });
    await funds.expectEscrowed(txHash, AMOUNT);

    try {
      if (!(await relayOpStackDeposit('base', txHash)).includes('RelayedMessage'))
        throw new Error('The deposit was not relayed');
    } catch (error) {
      sanitize(error);
    }
    await bridge.expectCardStatus('Base', 'Arrived', 60_000);
    await funds.expectArrived(AMOUNT);
    if ((await safeUnmockedRequests()).length !== 0)
      throw new Error('The Safe host was asked for something it does not answer');
  });

  it('A Safe missing on the destination needs a recipient, and the funds reach it', async () => {
    const owner = await claimedOwner();
    const safe = await freshSafe(owner, [NetworkName.mainnet]);
    await enableDeviceSafeMode({
      safe,
      owners: [owner],
      network: NetworkName.mainnet,
      networks: [NetworkName.mainnet]
    });
    const bridge = new BridgePage();
    await openOnEthereum(bridge);
    await bridge.selectDestination('optimism');
    await bridge.fillAmount('1');
    await expectHint(
      bridge,
      'Your Safe is not deployed on the destination network. Add a recipient address.'
    );
    if (!(await bridge.controlDisabled('bridge-review-cta')))
      throw new Error('Review was enabled without a recipient');

    await bridge.setRecipient(owner);
    await bridge.clickTestId('bridge-recipient-save');
    if ((await bridge.count('bridge-recipient-hint')) !== 0) throw new Error('The recipient hint stayed');
    const funds = await watchDeposit({ to: 'optimism', sender: safe, recipient: owner });
    await browser.waitUntil(async () => !(await bridge.controlDisabled('bridge-review-cta')), {
      timeout: 30_000,
      timeoutMsg: 'Review stayed disabled after a recipient was saved'
    });
    await bridge.clickTestId('bridge-review-cta');
    if (!(await bridge.text('bridge-modal-review'))) throw new Error('Review did not open');
    await bridge.confirm();

    await executeQueuedSafeTx((await takeQueued(L1_USDS)).safeTxHash);
    const deposit = await takeQueued(l1DepositBridge('optimism'));
    const txHash = await executeQueuedSafeTx(deposit.safeTxHash);
    await funds.expectEscrowed(txHash, AMOUNT);
    try {
      if (!(await relayOpStackDeposit('optimism', txHash)).includes('RelayedMessage'))
        throw new Error('The deposit was not relayed');
    } catch (error) {
      sanitize(error);
    }
    await bridge.expectCardStatus('OP Mainnet', 'Arrived', 60_000);
    await funds.expectArrived(AMOUNT);
    if ((await safeUnmockedRequests()).length !== 0)
      throw new Error('The Safe host was asked for something it does not answer');
  });

  it('A Safe with other owners on the destination needs a recipient', async () => {
    const owner = await claimedOwner();
    const networks = [NetworkName.mainnet, NetworkName.base];
    const safe = await freshSafe(owner, networks);
    try {
      await addSafeOwner({ safe, owner, newOwner: L1_USDS, network: NetworkName.base });
    } catch (error) {
      sanitize(error);
    }
    await enableDeviceSafeMode({ safe, owners: [owner], network: NetworkName.mainnet, networks });
    const bridge = new BridgePage();
    await openOnEthereum(bridge);
    await bridge.selectDestination('base');
    await bridge.fillAmount('1');
    await expectHint(
      bridge,
      'Your Safe has different owners on the destination network. Add a recipient address.'
    );
    if (!(await bridge.controlDisabled('bridge-review-cta')))
      throw new Error('Review was enabled without a recipient');
    if ((await queuedSafeTxs()).length !== 0) throw new Error('A Safe tx was queued');
    if ((await safeUnmockedRequests()).length !== 0)
      throw new Error('The Safe host was asked for something it does not answer');
  });

  it('A destination Safe that cannot be checked blocks Review until a recipient is set', async () => {
    const owner = await claimedOwner();
    const networks = [NetworkName.mainnet, NetworkName.base];
    const safe = await freshSafe(owner, networks);
    await enableDeviceSafeMode({ safe, owners: [owner], network: NetworkName.mainnet, networks });
    await failSafeInfoOn([NetworkName.base]);
    const bridge = new BridgePage();
    await openOnEthereum(bridge);
    await bridge.selectDestination('base');
    await bridge.fillAmount('1');
    await expectHint(bridge, "We couldn't check your Safe. Add a recipient address.");
    if (!(await bridge.controlDisabled('bridge-review-cta')))
      throw new Error('Review was enabled without a recipient');

    await bridge.setRecipient(owner);
    await bridge.clickTestId('bridge-recipient-save');
    await browser.waitUntil(async () => !(await bridge.controlDisabled('bridge-review-cta')), {
      timeout: 30_000,
      timeoutMsg: 'Review stayed disabled after a recipient was saved'
    });
    if ((await queuedSafeTxs()).length !== 0) throw new Error('A Safe tx was queued');
    if ((await safeUnmockedRequests()).length !== 0)
      throw new Error('The Safe host was asked for something it does not answer');
  });

  it('An Arbitrum deposit from a Safe warns about the aliased refund and delivers to the Safe', async () => {
    const owner = await claimedOwner();
    const networks = [NetworkName.mainnet, NetworkName.arbitrum];
    const safe = await freshSafe(owner, networks);
    try {
      await setEthBalance('1', NetworkName.mainnet, safe);
      await enableArbitrumShim(await getRpcUrlFromFile(NetworkName.arbitrum));
    } catch (error) {
      sanitize(error);
    }
    await enableDeviceSafeMode({ safe, owners: [owner], network: NetworkName.mainnet, networks });
    const bridge = new BridgePage();
    await openOnEthereum(bridge);
    await bridge.selectDestination('arbitrum');
    const funds = await watchDeposit({ to: 'arbitrum', sender: safe });

    await bridge.openReview('1');
    if (
      (await bridge.text('bridge-modal-aliased-refund')) !==
      "Unused ETH from the bridge fee is refunded to your Safe's aliased address on Arbitrum, not to your Safe."
    ) {
      throw new Error('Review did not warn about the aliased refund');
    }
    await bridge.confirm();

    await executeQueuedSafeTx((await takeQueued(L1_USDS)).safeTxHash);
    const deposit = await takeQueued(ARBITRUM_DEPOSIT.l1Gateway);
    const { functionName, args } = decodeFunctionData({
      abi: skyL1TokenGatewayImplementationAbi,
      data: deposit.data
    });
    if (functionName !== 'outboundTransferCustomRefund')
      throw new Error(`The deposit called ${functionName}`);
    const [token, refundTo, recipient, amount] = args;
    if (
      !isAddressEqual(token, L1_USDS) ||
      !isAddressEqual(refundTo, safe) ||
      !isAddressEqual(recipient, safe) ||
      amount !== AMOUNT
    ) {
      throw new Error('The deposit did not refund and deliver to the Safe');
    }
    if (BigInt(deposit.value) <= 0n) throw new Error('The deposit paid no ETH');

    const txHash = await executeQueuedSafeTx(deposit.safeTxHash);
    await funds.expectEscrowed(txHash, AMOUNT);
    const relayed = await relayArbitrumDeposit(txHash).catch(error => sanitize(error));
    if (!relayed.minted) throw new Error('The Arbitrum mint did not run');
    await publishArbitrumReceipt(relayed.ticket.ticketId, relayed.receipt);
    await bridge.expectCardStatus('Arbitrum One', 'Arrived', 60_000);
    await funds.expectArrived(AMOUNT);
    if ((await safeUnmockedRequests()).length !== 0)
      throw new Error('The Safe host was asked for something it does not answer');
  });
});
