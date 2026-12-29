import { browser } from '@wdio/globals';
import { parseUnits } from 'viem';
import { enableCctpTestAttester } from '@/test/e2e/utils/cctpAttester';
import { NetworkName } from '@/test/e2e/utils/constants';
import { l1AccountState, l2UsdsBalance } from '@/test/e2e/utils/bridgeRelay';
import { BridgePage, type CctpSource } from '../pages/BridgePage';

// Circle never attests a Tenderly fork burn. The dev server's /__fork-iris does, so the
// card is the signal. Do not stub iris-api.circle.com from the device.
const source: CctpSource = {
  chainName: 'Tenderly Base',
  sourceLabel: 'Base',
  network: NetworkName.base
};

const until = (check: () => Promise<boolean>, timeout: number, timeoutMsg: string) =>
  browser.waitUntil(
    async () => {
      try {
        return await check();
      } catch {
        return false;
      }
    },
    { timeout, interval: 1_000, timeoutMsg }
  );

describe('Bridge: L2 to Ethereum through CCTP', () => {
  before(async () => {
    // The dev server signs burns with these attesters. A fork that predates them stays Pending.
    await enableCctpTestAttester();
  });

  it('Base: review, confirm, then the card offers a Claim that delivers USDS on Ethereum', async () => {
    const bridge = new BridgePage();
    await bridge.prepare(source);
    const account = await bridge.connectedAddress();
    const before = (await l1AccountState(account)).usds;

    await bridge.openReview('5');
    await bridge.expectCctpReview('Review USDS bridge');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');

    await bridge.expectEthereumCard();
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await bridge.claim();
    await bridge.expectSuccess('Funds claimed successfully!');
    await until(
      async () => (await l1AccountState(account)).usds - before === parseUnits('5', 18),
      30_000,
      'Ethereum USDS did not increase by 5'
    );
    await bridge.expectEthereumCardGone(120_000);
  });

  it('Base: past the 6 decimals of USDC, only the first 6 are bridged and the rest stays in the wallet', async () => {
    const bridge = new BridgePage();
    await bridge.prepare(source);
    const account = await bridge.connectedAddress();
    const sent = parseUnits('1.234567', 18);
    const before = (await l1AccountState(account)).usds;
    const l2Before = await l2UsdsBalance('base', account);

    await bridge.openReview('1.2345678');
    await bridge.expectCctpReview();
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    await until(
      async () => l2Before - (await l2UsdsBalance('base', account)) === sent,
      30_000,
      'L2 USDS did not drop by the first 6 decimals'
    );

    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await bridge.claim();
    await bridge.expectSuccess('Funds claimed successfully!');
    await until(
      async () => (await l1AccountState(account)).usds - before === sent,
      30_000,
      'Ethereum USDS did not increase by the bridged 6 decimals'
    );
    await bridge.expectEthereumCardGone();
  });
});
