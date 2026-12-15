import { getAddress, parseUnits, type Address } from 'viem';
import { NetworkName } from '@/test/e2e/utils/constants';
import { l1AccountState, l2UsdsBalance } from '@/test/e2e/utils/bridgeRelay';
import { proveOpStackWithdrawalOnFork } from '@/test/e2e/utils/opStackWithdrawalProof';
import { BridgePage } from '../pages/BridgePage';
import { awaitDepositTxHash, keepPendingBridgesOnLoad, pendingTxHashes, poll } from '../pendingStore';

// L2 to Ethereum through SkyLink, picked in Review. The L2 forks relay nothing, so Finalize
// runs after the proof is placed on the Ethereum fork from the test process.
const AMOUNT = parseUnits('5', 18);
const cases = [
  {
    network: NetworkName.base,
    id: 'base' as const,
    chain: 'Tenderly Base',
    footnote: 'come back to Ethereum twice'
  },
  {
    network: NetworkName.arbitrum,
    id: 'arbitrum' as const,
    chain: 'Tenderly Arbitrum',
    footnote: 'finalize it on Ethereum to receive your USDS'
  }
] as const;

async function withdrawThroughSkyLink(
  bridge: BridgePage,
  source: (typeof cases)[number],
  account: Address,
  amount = '5'
) {
  await bridge.prepare({
    chainName: source.chain,
    sourceLabel: source.id === 'base' ? 'Base' : 'Arbitrum One',
    network: source.network
  });
  const before = await l2UsdsBalance(source.id, account);
  await bridge.openReview(amount);
  await bridge.pickSkyLink(source.footnote);
  const known = await pendingTxHashes('ethereum');
  await bridge.confirm();
  await bridge.expectSuccess('Bridge initiated!');
  await poll(
    async () => before - (await l2UsdsBalance(source.id, account)) === parseUnits(amount, 18),
    30_000,
    'The L2 balance did not drop by the withdrawn amount'
  );
  return awaitDepositTxHash('ethereum', known);
}

describe('Bridge: L2 to Ethereum through SkyLink', () => {
  for (const source of cases) {
    it(`${source.id}: pick SkyLink in Review, confirm, and the card waits for the withdrawal`, async () => {
      const bridge = new BridgePage();
      await bridge.gotoConnected({ batch: true });
      const account = getAddress(await bridge.connectedAddress());
      const txHash = await withdrawThroughSkyLink(bridge, source, account);
      if (!/^0x[0-9a-f]{64}$/.test(txHash)) throw new Error(`Withdrawal hash was ${txHash}`);
      // Arbitrum's fork can deliver the withdrawal before this read, so the card may already say Claimed.
      await poll(
        async () => {
          const status = await bridge.cardStatus('Ethereum');
          return status === 'Pending' || status === 'Claimed';
        },
        60_000,
        'The Ethereum card did not show the withdrawal'
      );
      if (!(await bridge.cardText('Ethereum')).includes('SkyLink'))
        throw new Error('The card was not SkyLink');
    });
  }

  it('base: once proven, Finalize on the card releases the USDS on Ethereum', async () => {
    await keepPendingBridgesOnLoad();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    const account = getAddress(await bridge.connectedAddress());
    const txHash = await withdrawThroughSkyLink(bridge, cases[0], account);
    await proveOpStackWithdrawalOnFork('base', txHash, account);
    const { usds: before } = await l1AccountState(account);
    await bridge.gotoConnected({ batch: true });
    await bridge.expectCardStatus('Ethereum', 'Ready to finalize', 90_000);
    await bridge.clickCardAction('Ethereum');
    await poll(
      async () => (await l1AccountState(account)).usds - before === AMOUNT,
      90_000,
      'Finalize did not release the USDS'
    );
    await bridge.expectCardStatus('Ethereum', 'Claimed', 90_000);
  });
});
