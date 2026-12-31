import { getAddress, keccak256, parseUnits, toHex } from 'viem';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { watchDeposit } from '@/test/e2e/utils/bridgeFunds';
import { relayOpStackDeposit } from '@/test/e2e/utils/bridgeRelay';
import { NetworkName } from '@/test/e2e/utils/constants';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { BridgePage } from '../pages/BridgePage';
import { resetRpcShim, setNullReceipts } from '../pageRpc';
import { awaitDepositTxHash, keepPendingBridgesOnLoad, poll } from '../pendingStore';
import { browser } from '@wdio/globals';

const AMOUNT = parseUnits('1', 18);

/** One new mainnet block, so a receipt held as missing is read again. */
async function mineMainnetBlock() {
  const rpcUrl = await getRpcUrlFromFile(NetworkName.mainnet);
  let response: Response;
  try {
    response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'evm_mine', params: [] })
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const sanitized = message.replace(/https?:\/\/\S+/g, 'the fork');
    if (error instanceof Error) error.message = sanitized;
    throw new Error(sanitized, { cause: error });
  }
  const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!response.ok || body?.error) {
    throw new Error(`Could not mine a block: ${body?.error?.message ?? response.status}`);
  }
}

async function deposit(bridge: BridgePage, to: 'optimism') {
  await bridge.selectDestination(to);
  await bridge.openReview('1');
  await bridge.confirm();
  await bridge.expectSuccess('Bridge initiated!');
  return awaitDepositTxHash(to);
}

describe('Bridge: pending list, persistence and accounts', () => {
  it('A reload restores the card at each stage, and tracking continues to delivery', async () => {
    await keepPendingBridgesOnLoad();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    const account = getAddress(await bridge.connectedAddress());
    const funds = await watchDeposit({ to: 'optimism', sender: account });
    const txHash = await deposit(bridge, 'optimism');
    await funds.expectEscrowed(txHash, AMOUNT);

    await bridge.gotoConnected({ batch: true });
    await bridge.expectCardStatus('OP Mainnet', 'Pending', 30_000);
    if ((await awaitDepositTxHash('optimism')) !== txHash)
      throw new Error('The reload lost the deposit hash');

    if (
      !(await relayOpStackDeposit('optimism', txHash, { gas: 150_000n })).includes('FailedRelayedMessage')
    ) {
      throw new Error('The relay was not recorded as failed');
    }
    await bridge.expectCardStatus('OP Mainnet', 'Action needed', 90_000);
    await bridge.gotoConnected({ batch: true });
    await bridge.expectCardStatus('OP Mainnet', 'Action needed', 60_000);
    if ((await bridge.text('pending-bridge-action')) !== 'Replay')
      throw new Error('The restored card did not offer Replay');
    await bridge.clickCardAction('OP Mainnet');
    await bridge.expectSuccess('Replay sent!');
    await funds.expectArrived(AMOUNT);
  });

  it('After storage is cleared, the deposit scan finds the bridge again and tracks it to Arrived', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    const account = getAddress(await bridge.connectedAddress());
    const funds = await watchDeposit({ to: 'optimism', sender: account });
    const txHash = await deposit(bridge, 'optimism');
    await funds.expectEscrowed(txHash, AMOUNT);

    await bridge.gotoConnected({ batch: true });
    await bridge.expectCardStatus('OP Mainnet', 'Pending', 60_000);
    if ((await awaitDepositTxHash('optimism')) !== txHash)
      throw new Error('The scan found a different deposit');
    if ((await bridge.cardCount()) !== 1) throw new Error('The scan added a second card');
    if (!(await relayOpStackDeposit('optimism', txHash)).includes('RelayedMessage'))
      throw new Error('The deposit did not relay');
    await bridge.expectCardStatus('OP Mainnet', 'Arrived', 60_000);
    await funds.expectArrived(AMOUNT);
  });

  it('Only the connected account on its chain family sees its bridges', async () => {
    await keepPendingBridgesOnLoad();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    const account = getAddress(await bridge.connectedAddress());
    await deposit(bridge, 'optimism');
    if ((await bridge.cardCount()) !== 1) throw new Error('The deposit did not leave a card');

    const other = '0x00000000000000000000000000000000000e2e01';
    await browser.execute(
      ({ own, scopes, fakeHash }) => {
        const key = `bridgePending:v1:${own}`;
        const [entry] = JSON.parse(localStorage.getItem(key) ?? '[]') as { id: string }[];
        for (const scope of scopes) {
          localStorage.setItem(
            `bridgePending:v1:${scope}`,
            JSON.stringify([{ ...entry, id: `${entry.id}-${scope}`, txHash: fakeHash }])
          );
        }
      },
      {
        own: `${TENDERLY_CHAIN_ID}:${account.toLowerCase()}`,
        scopes: [`${TENDERLY_CHAIN_ID}:${other}`, `1:${account.toLowerCase()}`],
        fakeHash: keccak256(toHex('e2e: foreign scope'))
      }
    );
    await bridge.gotoConnected({ batch: true });
    await bridge.expectCardStatus('OP Mainnet', 'Pending', 30_000);
    if ((await bridge.cardCount()) !== 1) throw new Error('A foreign scope was shown');
  });

  it('While the deposit is minimized, the form is locked until it is restored', async () => {
    await resetRpcShim();
    await setNullReceipts(true);
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: false });
    const account = getAddress(await bridge.connectedAddress());
    await bridge.selectDestination('optimism');
    const funds = await watchDeposit({ to: 'optimism', sender: account });
    await bridge.openReview('1');
    await bridge.confirm();
    await poll(
      async () => (await bridge.attribute('transaction-modal-close', 'aria-label')) === 'Minimize',
      30_000,
      'The modal did not offer Minimize once the approve was broadcast'
    );
    await bridge.clickTestId('transaction-modal-close');
    if (!(await bridge.text('bridge-locked')).includes('A transaction is in progress')) {
      throw new Error('The form was not locked while the transaction was minimized');
    }
    if ((await bridge.attribute('bridge-form', 'inert')) === null) throw new Error('The form was not inert');
    await bridge.clickTestId('minimized-transaction-toast');
    await poll(
      async () =>
        (await bridge.count('transaction-status-badge')) > 0 ||
        (await bridge.count('bridge-modal-review')) > 0,
      15_000,
      'The minimized transaction did not reopen'
    );
    await setNullReceipts(false);
    // The receipt watcher reads again on the next block. This fork does not mine an empty one.
    await mineMainnetBlock();
    await bridge.expectSuccess('Bridge initiated!');
    if ((await bridge.count('bridge-locked')) !== 0)
      throw new Error('The lock stayed after the bridge was sent');
    await funds.expectEscrowed(await awaitDepositTxHash('optimism'), AMOUNT);
  });
});
