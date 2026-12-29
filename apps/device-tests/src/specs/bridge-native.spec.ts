import {
  createPublicClient,
  decodeFunctionData,
  getAddress,
  http,
  parseUnits,
  type Address,
  type Hex
} from 'viem';
import { skyL1TokenBridgeImplementationAbi } from '@/hooks/generated';
import { L1_USDS, OP_STACK_DEPOSIT } from '@/modules/bridge/adapters/nativeDeposit/contracts';
import { NetworkName } from '@/test/e2e/utils/constants';
import { watchDeposit } from '@/test/e2e/utils/bridgeFunds';
import {
  closeOpStackBridge,
  l1AccountState,
  l2UsdsBalance,
  relayOpStackDeposit
} from '@/test/e2e/utils/bridgeRelay';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { BridgePage } from '../pages/BridgePage';
import {
  bundleCount,
  resetRpcShim,
  revertReceiptsTo,
  sentTransactions,
  setDropReceipts,
  setSendRules,
  setStubPrices
} from '../pageRpc';
import { awaitDepositTxHash, pendingDepositTxHash, poll } from '../pendingStore';
import { browser } from '@wdio/globals';

// Ethereum → L2 native USDS deposits. The L2 forks never derive deposits from the L1 fork,
// so each case relays the deposit itself. Serial: the closed-bridge case flips the shared Base bridge.
const BASE_L2_USDS = '0x820C137fa70C8691f0e44Dc420a5e53c168921Dc';
const L1_ONLY_CONTRACT = '0x35D1b3F3D7966A1DFe207aa4514C12a259A0492B';
const REJECTED = { action: 'error' as const, code: 4001, message: 'User rejected the request.' };

describe('Bridge: Ethereum to L2 native deposits', () => {
  // A case that fails after arming a wallet refusal must not leave that refusal for the next case.
  afterEach(async () => {
    try {
      await setSendRules([]);
    } catch {
      // The session is already gone, so there is nothing left to clear.
    }
  });
  it('Base: review, confirm, then the card follows the relay to Arrived', async () => {
    await resetRpcShim();
    await setStubPrices(true);
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('base');
    const account = await bridge.connectedAddress();
    const before = await l2UsdsBalance('base', account);
    const funds = await watchDeposit({ to: 'base', sender: account });

    await bridge.openReview('5');
    let dialog = '';
    await browser
      .waitUntil(
        async () => {
          dialog = await bridge.dialogText();
          return dialog.includes('Review USDS bridge');
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Review did not name the USDS bridge. Dialog was "${dialog}"`);
      });
    if (!(await bridge.modalRow('Bridge type')).includes('SkyLink'))
      throw new Error('Bridge type was not SkyLink');
    await poll(
      async () => (await bridge.modalRow('Network fee')).includes('$'),
      30_000,
      'Network fee never showed a price'
    );

    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    if ((await bundleCount()) !== 1) throw new Error(`Expected one bundle, saw ${await bundleCount()}`);

    await bridge.expectCardStatus('Base', 'Pending', 30_000);
    const txHash = await awaitDepositTxHash('base');
    await funds.expectEscrowed(txHash, parseUnits('5', 18));
    if (!(await relayOpStackDeposit('base', txHash)).includes('RelayedMessage')) {
      throw new Error('The deposit did not relay');
    }
    await bridge.expectCardStatus('Base', 'Arrived', 60_000);
    if ((await bridge.cardCount()) !== 1) throw new Error('The arrived card was not the only one');
    if ((await l2UsdsBalance('base', account)) - before !== parseUnits('5', 18)) {
      throw new Error('Base USDS did not increase by 5');
    }
    await funds.expectArrived(parseUnits('5', 18));
  });

  it('OP Mainnet: a failed relay asks for a Replay that delivers the funds', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('optimism');
    const account = await bridge.connectedAddress();
    const before = await l2UsdsBalance('optimism', account);
    const funds = await watchDeposit({ to: 'optimism', sender: account });

    await bridge.openReview('3');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    const txHash = await awaitDepositTxHash('optimism');
    await funds.expectEscrowed(txHash, parseUnits('3', 18));
    if (
      !(await relayOpStackDeposit('optimism', txHash, { gas: 150_000n })).includes('FailedRelayedMessage')
    ) {
      throw new Error('The relay was not recorded as failed');
    }

    await bridge.expectCardStatus('OP Mainnet', 'Action needed', 90_000);
    if ((await bridge.count('pending-bridge-note')) < 1) throw new Error('The replay note was missing');
    if ((await bridge.text('pending-bridge-action')) !== 'Replay')
      throw new Error('The action was not Replay');
    await bridge.clickCardAction('OP Mainnet');
    await bridge.expectSuccess('Replay sent!');
    await poll(
      async () => (await l2UsdsBalance('optimism', account)) - before === parseUnits('3', 18),
      30_000,
      'OP Mainnet USDS did not increase by 3'
    );
    await funds.expectArrived(parseUnits('3', 18));
  });

  it('Recipients that would trap the funds are refused', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('base');

    await bridge.setRecipient('0x0000000000000000000000000000000000000000');
    if ((await bridge.text('bridge-recipient-error')) !== 'Enter a valid address.') {
      throw new Error(`Recipient error was "${await bridge.text('bridge-recipient-error')}"`);
    }
    if (await bridge.enabled('bridge-recipient-save'))
      throw new Error('Save was enabled for the zero address');

    await bridge.setRecipient(BASE_L2_USDS);
    if (!(await bridge.text('bridge-recipient-error')).includes('token or bridge contract')) {
      throw new Error('A token address was accepted as a recipient');
    }

    await bridge.setRecipient(L1_ONLY_CONTRACT);
    await bridge.clickTestId('bridge-recipient-save');
    await bridge.fillAmount('1');
    await poll(
      async () =>
        (await bridge.text('bridge-recipient-blocked')).includes("doesn't exist on the destination network"),
      30_000,
      'A contract missing on Base did not block the recipient'
    );
    if (await bridge.reviewEnabled())
      throw new Error('Review stayed enabled for a recipient that does not exist on Base');
  });

  it('A closed bridge blocks Review', async () => {
    const reopen = await closeOpStackBridge('base');
    try {
      const bridge = new BridgePage();
      await bridge.gotoConnected({ batch: true });
      await bridge.selectDestination('base');
      await bridge.fillAmount('1');
      await poll(
        async () => (await bridge.text('bridge-blocked')) === 'This route is temporarily unavailable.',
        30_000,
        'A closed bridge did not block Review'
      );
      if (await bridge.reviewEnabled()) throw new Error('Review stayed enabled while the bridge was closed');
    } finally {
      await reopen();
    }
  });

  it('A bridge that closes after Review sends nothing on Confirm, and Try again sends once it reopens', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('unichain');
    const account = await bridge.connectedAddress();
    const before = await l1AccountState(account);
    await bridge.openReview('1');
    // The closed bridge is only read when Confirm sends. Closing earlier leaves Confirm disabled.
    await bridge.waitForConfirm();
    const reopen = await closeOpStackBridge('unichain');
    try {
      await bridge.confirm();
      await poll(
        async () => {
          const dialog = await bridge.dialogText();
          return (
            dialog.includes('Transaction not sent') &&
            dialog.includes('The bridge is closed to new deposits.')
          );
        },
        60_000,
        'Confirm did not refuse the closed bridge'
      );
      await expectNothingSent(bridge, account, before);
    } finally {
      await reopen();
    }
    await retryOnce(bridge, account, before);
  });

  it('A send rejected in the wallet leaves nothing pending, and Try again sends it once', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('unichain');
    const account = await bridge.connectedAddress();
    const before = await l1AccountState(account);
    await bridge.openReview('1');
    await setSendRules([REJECTED]);
    await bridge.confirm();
    await poll(
      async () =>
        (await bridge.dialogText()).includes('You declined the bundled transaction in your wallet.'),
      60_000,
      'A rejected bundle did not say it was declined'
    );
    await expectNothingSent(bridge, account, before);
    await setSendRules([]);
    await retryOnce(bridge, account, before);
  });

  it('A send that fails after the approve leaves nothing pending, and Try again sends it once', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('unichain');
    const account = await bridge.connectedAddress();
    const before = await l1AccountState(account);
    await bridge.openReview('1');
    await setSendRules([{ to: L1_USDS.toLowerCase(), action: 'pass' }, { action: 'abort' }]);
    await bridge.confirm();
    // The deposit never reached the node, but the wallet can't prove that (APP-722).
    await poll(
      async () => (await bridge.dialogText()).includes('Transaction not confirmed'),
      60_000,
      'The failed deposit did not surface'
    );
    const deposits = (await sentTransactions()).filter(
      tx => tx.to.toLowerCase() !== L1_USDS.toLowerCase()
    ).length;
    if (deposits !== 1) throw new Error(`Expected one aborted deposit, saw ${deposits}`);
    const approves = (await sentTransactions()).filter(
      tx => tx.to.toLowerCase() === L1_USDS.toLowerCase()
    ).length;
    await expectNothingSent(bridge, account, before, approves);
    await setSendRules([]);
    await retryOnce(bridge, account, before);
  });

  it('A wallet without bundles signs each leg on its own, and the card gets the deposit hash', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: false });
    await bridge.selectDestination('unichain');
    const account = await bridge.connectedAddress();
    const before = await l1AccountState(account);
    const funds = await watchDeposit({ to: 'unichain', sender: account });
    await bridge.openReview('1');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    if ((await bridge.cardCount()) !== 1) throw new Error('The deposit did not leave a card');
    const txHash = await pendingDepositTxHash('unichain');
    if (!txHash) throw new Error('The card never received the deposit hash');
    await funds.expectEscrowed(txHash, parseUnits('1', 18));
    const after = await l1AccountState(account);
    const sends = (await sentTransactions()).length;
    if (after.usds !== before.usds - parseUnits('1', 18)) throw new Error('USDS was not debited');
    if (sends < 1) throw new Error('The wallet sent nothing');
    if (after.nonce !== before.nonce + sends) throw new Error('The nonce did not move with each send');
  });

  it('A bundle whose receipt never reached the tab keeps its card, and the deposit scan fills it after a reload', async () => {
    await resetRpcShim();
    await setDropReceipts(true);
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('base');
    const account = await bridge.connectedAddress();
    const funds = await watchDeposit({ to: 'base', sender: account });
    await bridge.openReview('2');
    await bridge.confirm();
    await poll(
      async () => (await bridge.cardText('Base')).includes('Confirming on Ethereum'),
      60_000,
      'The card did not wait on a receipt'
    );
    if (await pendingDepositTxHash('base'))
      throw new Error('The hash was recorded before the receipt arrived');
    await setDropReceipts(false);
    await bridge.gotoConnected({ batch: true });
    const txHash = await awaitDepositTxHash('base');
    if ((await bridge.cardText('Base')).includes('Confirming on Ethereum')) {
      throw new Error('The card was still confirming after the reload');
    }
    if ((await bridge.cardCount()) !== 1) throw new Error('The scan added a second card');
    await funds.expectEscrowed(txHash, parseUnits('2', 18));
    if (!(await relayOpStackDeposit('base', txHash)).includes('RelayedMessage'))
      throw new Error('The deposit did not relay');
    await bridge.expectCardStatus('Base', 'Arrived', 60_000);
    await funds.expectArrived(parseUnits('2', 18));
  });

  for (const { network, label } of [
    { network: 'optimism', label: 'OP Mainnet' },
    { network: 'unichain', label: 'Unichain' }
  ] as const) {
    it(`${label}: the deposit sends the expected bridge call, and the card follows the relay to Arrived`, async () => {
      await resetRpcShim();
      const bridge = new BridgePage();
      await bridge.gotoConnected({ batch: true });
      await bridge.selectDestination(network);
      const account = getAddress(await bridge.connectedAddress());
      const amount = parseUnits('1', 18);
      const before = await l2UsdsBalance(network, account);
      const funds = await watchDeposit({ to: network, sender: account });
      await bridge.openReview('1');
      await bridge.confirm();
      await bridge.expectSuccess('Bridge initiated!');
      const deposit = (await sentTransactions()).at(-1);
      if (!deposit) throw new Error('No deposit was sent');
      if (BigInt(deposit.value) !== 0n) throw new Error('The deposit sent ETH');
      const l1 = createPublicClient({ transport: http(await getRpcUrlFromFile(NetworkName.mainnet)) });
      const depositTo = getAddress(deposit.to);
      const read = (functionName: 'otherBridge' | 'l1ToL2Token', args?: [Address]) =>
        l1.readContract({
          address: depositTo,
          abi: skyL1TokenBridgeImplementationAbi,
          functionName,
          args
        } as never) as Promise<Address>;
      if (depositTo !== getAddress(OP_STACK_DEPOSIT[network].l1TokenBridge)) {
        throw new Error(`Deposit went to ${depositTo}`);
      }
      if (getAddress(await read('otherBridge')) !== getAddress(OP_STACK_DEPOSIT[network].l2TokenBridge)) {
        throw new Error('otherBridge did not match the L2 bridge');
      }
      const remoteToken = getAddress(await read('l1ToL2Token', [L1_USDS]));
      const decoded = decodeFunctionData({
        abi: skyL1TokenBridgeImplementationAbi,
        data: deposit.data as Hex
      });
      if (decoded.functionName !== 'bridgeERC20To') throw new Error(`Call was ${decoded.functionName}`);
      const args = decoded.args as readonly [Address, Address, Address, bigint, number, Hex];
      if (getAddress(args[0]) !== getAddress(L1_USDS) || getAddress(args[1]) !== remoteToken) {
        throw new Error('bridgeERC20To tokens did not match');
      }
      if (getAddress(args[2]) !== account || args[3] !== amount || args[4] !== 300_000 || args[5] !== '0x') {
        throw new Error('bridgeERC20To args did not match the reviewed deposit');
      }
      const txHash = await awaitDepositTxHash(network);
      await funds.expectEscrowed(txHash, amount);
      if (!(await relayOpStackDeposit(network, txHash)).includes('RelayedMessage'))
        throw new Error('The deposit did not relay');
      await bridge.expectCardStatus(label, 'Arrived', 60_000);
      if ((await l2UsdsBalance(network, account)) - before !== amount)
        throw new Error(`${label} USDS did not increase`);
      await funds.expectArrived(amount);
    });
  }

  it('OP Mainnet: a Replay declined in the wallet keeps Action needed, and the Replay sent after delivers', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('optimism');
    const account = await bridge.connectedAddress();
    const before = await l2UsdsBalance('optimism', account);
    const funds = await watchDeposit({ to: 'optimism', sender: account });
    await bridge.openReview('1');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    const txHash = await awaitDepositTxHash('optimism');
    await funds.expectEscrowed(txHash, parseUnits('1', 18));
    if (
      !(await relayOpStackDeposit('optimism', txHash, { gas: 150_000n })).includes('FailedRelayedMessage')
    ) {
      throw new Error('The relay was not recorded as failed');
    }
    await bridge.expectCardStatus('OP Mainnet', 'Action needed', 90_000);
    await setSendRules([REJECTED]);
    await bridge.clickCardAction('OP Mainnet');
    await poll(
      async () => (await bridge.dialogText()).toLowerCase().includes('declined'),
      60_000,
      'The declined replay was not shown'
    );
    await bridge.clickTestId('transaction-modal-close');
    await bridge.switchChain('Tenderly Mainnet');
    await bridge.expectCardStatus('OP Mainnet', 'Action needed', 30_000);
    if ((await l2UsdsBalance('optimism', account)) !== before)
      throw new Error('A declined replay moved USDS');
    await setSendRules([]);
    await bridge.clickCardAction('OP Mainnet');
    await bridge.expectSuccess('Replay sent!');
    await poll(
      async () => (await l2UsdsBalance('optimism', account)) - before === parseUnits('1', 18),
      30_000,
      'The replay did not deliver'
    );
    await funds.expectArrived(parseUnits('1', 18));
  });

  it('A bridge closed after the deposit is sent still delivers it: the L2 side never checks isOpen', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('unichain');
    const account = await bridge.connectedAddress();
    const before = await l2UsdsBalance('unichain', account);
    const funds = await watchDeposit({ to: 'unichain', sender: account });
    await bridge.openReview('1');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    const txHash = await awaitDepositTxHash('unichain');
    await funds.expectEscrowed(txHash, parseUnits('1', 18));
    const reopen = await closeOpStackBridge('unichain');
    try {
      if (!(await relayOpStackDeposit('unichain', txHash)).includes('RelayedMessage')) {
        throw new Error('A closed bridge stopped the L2 relay');
      }
      await bridge.expectCardStatus('Unichain', 'Arrived', 60_000);
      if ((await l2UsdsBalance('unichain', account)) - before !== parseUnits('1', 18)) {
        throw new Error('Unichain USDS did not increase');
      }
      await funds.expectArrived(parseUnits('1', 18));
    } finally {
      await reopen();
    }
  });

  it('A deposit that reverts on Ethereum reads Failed, with nothing to do on the L2', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('unichain');
    await bridge.openReview('1');
    await revertReceiptsTo(getAddress(OP_STACK_DEPOSIT.unichain.l1TokenBridge));
    await bridge.confirm();
    await poll(
      async () =>
        (await sentTransactions()).some(
          tx => tx.to.toLowerCase() === OP_STACK_DEPOSIT.unichain.l1TokenBridge.toLowerCase()
        ),
      60_000,
      'The deposit was not sent'
    );
    await bridge.expectCardStatus('Unichain', 'Failed', 90_000);
    const action = await bridge.cardOffersAction('Unichain');
    if (action === null) throw new Error('The failed card disappeared');
    if (action) throw new Error('A reverted deposit still offered an action');
  });
});

async function expectNothingSent(
  bridge: BridgePage,
  account: Address,
  before: Awaited<ReturnType<typeof l1AccountState>>,
  approves = 0
) {
  if (await pendingDepositTxHash('unichain')) throw new Error('A refused send left a pending hash');
  if ((await bridge.cardCount()) !== 0) throw new Error('A refused send left a card');
  const after = await l1AccountState(account);
  if (after.usds !== before.usds) throw new Error('A refused send moved USDS');
  if (after.nonce !== before.nonce + approves)
    throw new Error(`Nonce moved by ${after.nonce - before.nonce}, expected ${approves}`);
}

async function retryOnce(
  bridge: BridgePage,
  account: Address,
  before: Awaited<ReturnType<typeof l1AccountState>>
) {
  await bridge.clickButton('Try again');
  await bridge.expectSuccess('Bridge initiated!');
  await poll(async () => (await bridge.cardCount()) === 1, 30_000, 'Try again did not leave one card');
  await awaitDepositTxHash('unichain');
  if ((await l1AccountState(account)).usds !== before.usds - parseUnits('1', 18)) {
    throw new Error('Try again did not deposit 1 USDS');
  }
}
