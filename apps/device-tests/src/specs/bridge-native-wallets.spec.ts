import { createPublicClient, erc20Abi, getAddress, http, parseUnits, type Address } from 'viem';
import { L1_USDS, l1DepositBridge } from '@/modules/bridge/adapters/nativeDeposit/contracts';
import { NetworkName } from '@/test/e2e/utils/constants';
import { watchDeposit } from '@/test/e2e/utils/bridgeFunds';
import { l1AccountState } from '@/test/e2e/utils/bridgeRelay';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { BridgePage } from '../pages/BridgePage';
import { heldSendCount, releaseHeldSends, resetRpcShim, sentTransactions, setSendRules } from '../pageRpc';
import { awaitDepositTxHash, pendingDepositTxHash, poll } from '../pendingStore';

const AMOUNT = parseUnits('1', 18);
const REJECTED = { action: 'error' as const, code: 4001, message: 'User rejected the request.' };
const UNAUTHORIZED = {
  action: 'error' as const,
  code: 4100,
  message: 'The requested method and/or account has not been authorized by the user.'
};

async function allowance(owner: Address, spender: Address) {
  const l1 = createPublicClient({ transport: http(await getRpcUrlFromFile(NetworkName.mainnet)) });
  return l1.readContract({
    address: L1_USDS,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [owner, spender]
  });
}

async function expectNoBridge(
  bridge: BridgePage,
  account: Address,
  before: Awaited<ReturnType<typeof l1AccountState>>,
  approves = 0
) {
  if (await pendingDepositTxHash('optimism')) throw new Error('A refused send left a pending hash');
  if ((await bridge.cardCount()) !== 0) throw new Error('A refused send left a card');
  const after = await l1AccountState(account);
  if (after.usds !== before.usds) throw new Error('A refused send moved USDS');
  if (after.nonce !== before.nonce + approves) throw new Error('The nonce did not match the mined approves');
}

describe('Bridge: wallets', () => {
  it('Rejecting the approve sends nothing and leaves no card', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: false });
    await bridge.selectDestination('optimism');
    const account = getAddress(await bridge.connectedAddress());
    const spender = l1DepositBridge('optimism');
    const before = await l1AccountState(account);
    const prior = await allowance(account, spender);
    await bridge.openReview('1');
    await setSendRules([{ to: L1_USDS.toLowerCase(), ...REJECTED }]);
    await bridge.confirm();
    await poll(
      async () => {
        const dialog = await bridge.dialogText();
        return dialog.includes('Approve declined') && dialog.includes('Nothing was sent.');
      },
      60_000,
      'A declined approve was not explained'
    );
    const sent = (await sentTransactions()).map(tx => getAddress(tx.to));
    if (sent.join() !== getAddress(L1_USDS)) throw new Error(`Decline saw ${sent.join(', ')}`);
    await expectNoBridge(bridge, account, before);
    if ((await allowance(account, spender)) !== prior)
      throw new Error('A declined approve changed the allowance');
  });

  it('Rejecting the bridge after the approve leaves no card, keeps the approve reported, and Try again only bridges', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: false });
    await bridge.selectDestination('optimism');
    const account = getAddress(await bridge.connectedAddress());
    const spender = l1DepositBridge('optimism');
    const before = await l1AccountState(account);
    await bridge.openReview('1');
    await setSendRules([
      { to: L1_USDS.toLowerCase(), action: 'pass' },
      { action: 'error', code: 4001, message: 'User rejected the request.' }
    ]);
    await bridge.confirm();
    await poll(
      async () => {
        const dialog = await bridge.dialogText();
        return dialog.includes('Bridge declined') && !dialog.includes('Approve declined');
      },
      60_000,
      'The declined bridge was reported as a declined approve'
    );
    const sent = (await sentTransactions()).map(tx => getAddress(tx.to));
    const expected = [L1_USDS, spender].map(address => getAddress(address));
    if (sent.join() !== expected.join()) throw new Error(`Sends were ${sent.join(', ')}`);
    await expectNoBridge(bridge, account, before, 1);
    if ((await allowance(account, spender)) !== AMOUNT)
      throw new Error('The mined approve did not leave the allowance');

    await resetRpcShim();
    const funds = await watchDeposit({ to: 'optimism', sender: account });
    await bridge.clickButton('Try again');
    await bridge.expectSuccess('Bridge initiated!');
    const retry = (await sentTransactions()).map(tx => getAddress(tx.to));
    if (retry.join() !== getAddress(spender)) throw new Error(`Try again sent ${retry.join(', ')}`);
    await poll(async () => (await bridge.cardCount()) === 1, 30_000, 'Try again did not leave a card');
    await funds.expectEscrowed(await awaitDepositTxHash('optimism'), AMOUNT);
    if ((await l1AccountState(account)).usds !== before.usds - AMOUNT)
      throw new Error('Try again did not deposit 1 USDS');
  });

  it('A wallet that refuses the send with 4100 asks to reconnect, and Try again sends it once', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: false });
    await bridge.selectDestination('optimism');
    const account = getAddress(await bridge.connectedAddress());
    const before = await l1AccountState(account);
    await bridge.openReview('1');
    await setSendRules([{ to: L1_USDS.toLowerCase(), ...UNAUTHORIZED }]);
    await bridge.confirm();
    await poll(
      async () => (await bridge.dialogText()).includes("Your wallet didn't allow this request."),
      60_000,
      'A 4100 did not ask to reconnect'
    );
    await expectNoBridge(bridge, account, before);
    // The 4100 was recorded. The retry is what this checks, the same as a fresh route.
    await resetRpcShim();
    const funds = await watchDeposit({ to: 'optimism', sender: account });
    await bridge.clickButton('Try again');
    await bridge.expectSuccess('Bridge initiated!');
    const sent = (await sentTransactions()).map(tx => getAddress(tx.to));
    const expected = [L1_USDS, l1DepositBridge('optimism')].map(address => getAddress(address));
    if (sent.join() !== expected.join()) throw new Error(`The retry sent ${sent.join(', ')}`);
    await funds.expectEscrowed(await awaitDepositTxHash('optimism'), AMOUNT);
    if ((await l1AccountState(account)).usds !== before.usds - AMOUNT)
      throw new Error('The retry did not deposit 1 USDS');
  });

  it('Disconnecting while the bridge waits in the wallet leaves no half-recorded bridge', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: false });
    await bridge.selectDestination('optimism');
    const account = getAddress(await bridge.connectedAddress());
    const before = await l1AccountState(account);
    await bridge.openReview('1');
    await setSendRules([{ to: L1_USDS.toLowerCase(), action: 'pass' }, { action: 'hold' }]);
    await bridge.confirm();
    await poll(async () => (await heldSendCount()) === 1, 60_000, 'The deposit was not held in the wallet');
    await bridge.clickTestId('transaction-modal-close');
    await poll(async () => (await bridge.dialogText()) === '', 15_000, 'The modal stayed open');
    await bridge.disconnect();
    await releaseHeldSends('abort');
    if ((await bridge.cardCount()) !== 0) throw new Error('A dropped send left a card');
    if (await pendingDepositTxHash('optimism')) throw new Error('A dropped send left a hash');
    const after = await l1AccountState(account);
    if (after.usds !== before.usds) throw new Error('A dropped send moved USDS');
  });
});
