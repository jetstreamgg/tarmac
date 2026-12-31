import { browser } from '@wdio/globals';
import { getAddress, isAddress, parseUnits, type Address } from 'viem';
import {
  MESSAGE_TRANSMITTER_V2,
  TOKEN_MESSENGER_V2,
  cctpL2Contracts,
  type CctpL2NetworkId
} from '@/modules/bridge/adapters/cctp/contracts';
import { l2WithdrawalBridge } from '@/modules/bridge/adapters/nativeWithdrawal/contracts';
import { enableCctpTestAttester } from '@/test/e2e/utils/cctpAttester';
import { NetworkName } from '@/test/e2e/utils/constants';
import { l1AccountState, l2UsdsBalance } from '@/test/e2e/utils/bridgeRelay';
import { forkRpcUrl, l2GateStubs, psm3Pocket, wrapperTinStub } from '../cctpGate';
import { BridgePage, type CctpSource } from '../pages/BridgePage';
import {
  clearForkCallStubs,
  clearSent,
  resetRpcShim,
  sentTransactions,
  setForkCallStubs,
  stubHitCount
} from '../pageRpc';

// APP-646: CCTP's gate from an L2 to Ethereum, read short or closed for this page only.
// The device answers those eth_calls in the page. It does not write the shared fork.

const AMOUNT = '2';

const SOURCES = {
  base: { chainName: 'Tenderly Base', sourceLabel: 'Base', network: 'base' },
  optimism: { chainName: 'Tenderly Optimism', sourceLabel: 'OP Mainnet', network: 'optimism' },
  unichain: { chainName: 'Tenderly Unichain', sourceLabel: 'Unichain', network: 'unichain' },
  arbitrum: { chainName: 'Tenderly Arbitrum', sourceLabel: 'Arbitrum One', network: 'arbitrum' }
} as const satisfies Record<CctpL2NetworkId, CctpSource>;

/** SkyLink copy once CCTP falls back because PSM3's pocket cannot pay the swap. */
const FALLBACKS = [
  { network: 'base', eta: '5 days', action: 'Prove' },
  { network: 'optimism', eta: '7 days', action: 'Prove' },
  { network: 'unichain', eta: '7 days', action: 'Prove' },
  { network: 'arbitrum', eta: '6.5 days', action: 'Finalize' }
] as const satisfies readonly {
  network: CctpL2NetworkId;
  eta: string;
  action: 'Prove' | 'Finalize';
}[];

/** Prove chains need two Ethereum visits; Finalize is the one trip that pays out. */
const fallbackFootnote = (action: (typeof FALLBACKS)[number]['action']) =>
  action === 'Prove' ? 'come back to Ethereum twice' : 'finalize it on Ethereum to receive your USDS';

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

const sentTo = async (): Promise<Address[]> => {
  const sent = await sentTransactions();
  return sent.filter(tx => isAddress(tx.to)).map(tx => getAddress(tx.to));
};

const expectRow = async (bridge: BridgePage, label: string, fragment: string) => {
  let row = '';
  await browser
    .waitUntil(
      async () => {
        row = await bridge.modalRow(label);
        return row.includes(fragment);
      },
      { timeout: 30_000, interval: 300 }
    )
    .catch(() => {
      throw new Error(`${label} row was "${row}"`);
    });
};

const expectVisible = async (bridge: BridgePage, fragment: string, timeout = 30_000) => {
  await browser.waitUntil(async () => (await bridge.visibleText()).includes(fragment), {
    timeout,
    interval: 500,
    timeoutMsg: `Page did not show "${fragment}"`
  });
};

describe('Bridge: CCTP gate from an L2 to Ethereum', () => {
  beforeEach(async () => {
    await resetRpcShim();
  });

  for (const { network, eta, action } of FALLBACKS) {
    const source = SOURCES[network];
    const footnote = fallbackFootnote(action);

    it(`${source.sourceLabel}: without the USDC on PSM3, Review opens on SkyLink and Confirm sends the native withdrawal`, async () => {
      const pocket = await psm3Pocket(network);
      await setForkCallStubs(
        await forkRpcUrl(NetworkName[network]),
        l2GateStubs(network, pocket, { pocketUsdc: 0n })
      );
      const bridge = new BridgePage();
      await bridge.prepare(source);
      await clearSent();
      const account = await bridge.connectedAddress();
      const before = await l2UsdsBalance(network, account);

      await bridge.openReview(AMOUNT);
      await expectRow(bridge, 'Bridge type', 'SkyLink');
      await expectRow(bridge, 'Estimated arrival', `~${eta}`);
      await expectVisible(bridge, footnote);
      await expectVisible(bridge, 'CCTP route unavailable');
      await expectVisible(bridge, `Not enough USDC liquidity on ${source.sourceLabel} for CCTP.`);
      await expectVisible(bridge, `We switched you to SkyLink, which takes about ${eta}.`);

      await bridge.clickTestId('bridge-modal-route-toggle');
      await expectVisible(bridge, 'Insufficient liquidity');
      if (!(await bridge.controlDisabled('bridge-route-option-cctp'))) {
        throw new Error('CCTP stayed selectable');
      }
      if (!(await bridge.text('bridge-route-option-cctp')).includes('Insufficient liquidity')) {
        throw new Error(`CCTP option was "${await bridge.text('bridge-route-option-cctp')}"`);
      }
      await bridge.clickTestId('bridge-route-picker-back');
      await expectRow(bridge, 'Bridge type', 'SkyLink');
      if ((await sentTo()).length !== 0) throw new Error('A transaction was sent before Confirm');

      await bridge.confirm();
      await bridge.expectSuccess('Bridge initiated!');
      const sent = await sentTo();
      const skyLink = getAddress(l2WithdrawalBridge(network).bridge);
      if (sent.at(-1) !== skyLink) {
        const hits = await stubHitCount();
        throw new Error(`The withdrawal was not sent to SkyLink (${hits} stubbed reads)`);
      }
      if (sent.includes(getAddress(cctpL2Contracts(network).psm3)))
        throw new Error('The swap to USDC was sent');
      if (sent.includes(getAddress(TOKEN_MESSENGER_V2))) throw new Error('The CCTP burn was sent');
      await until(
        async () => before - (await l2UsdsBalance(network, account)) === parseUnits(AMOUNT, 18),
        30_000,
        'L2 USDS did not drop by 2'
      );
      await expectSkyLinkCard(bridge, action, network);
    });

    it(`${source.sourceLabel}: without the USDC on PSM3 and with SkyLink closed, Review is blocked`, async () => {
      const pocket = await psm3Pocket(network);
      await setForkCallStubs(
        await forkRpcUrl(NetworkName[network]),
        l2GateStubs(network, pocket, { pocketUsdc: 0n, skyLinkClosed: true })
      );
      const bridge = new BridgePage();
      await bridge.prepare(source);
      await bridge.fillAmount(AMOUNT);
      const expected = `Bridging from ${source.sourceLabel} to Ethereum is unavailable right now. Try again later.`;
      let blocked = '';
      try {
        await browser.waitUntil(
          async () => {
            blocked = await bridge.text('bridge-blocked');
            return blocked === expected;
          },
          { timeout: 60_000, interval: 500 }
        );
      } catch (error) {
        const hits = await stubHitCount();
        const message = `Blocked message was "${blocked}" (${hits} stubbed reads)`;
        throw new Error(message, { cause: error });
      }
      if (!(await bridge.controlDisabled('bridge-review-cta'))) throw new Error('Review stayed enabled');
    });
  }

  it('PSM3 liquidity that drops after Review is read again at Confirm, and nothing is sent', async () => {
    const pocket = await psm3Pocket('base');
    const url = await forkRpcUrl(NetworkName.base);
    await setForkCallStubs(url, l2GateStubs('base', pocket));
    const bridge = new BridgePage();
    await bridge.prepare(SOURCES.base);
    await clearSent();
    const account = await bridge.connectedAddress();
    const before = await l2UsdsBalance('base', account);

    await bridge.openReview(AMOUNT);
    await expectRow(bridge, 'Bridge type', 'CCTP');

    await setForkCallStubs(url, l2GateStubs('base', pocket, { pocketUsdc: 0n }));
    await bridge.confirm();
    await expectVisible(bridge, 'There is not enough liquidity to bridge this amount.', 60_000);
    if ((await sentTo()).length !== 0) throw new Error('A transaction was sent');
    if ((await l2UsdsBalance('base', account)) !== before) throw new Error('L2 USDS changed');
    if ((await bridge.cardCount()) !== 0) throw new Error('A card was opened');
  });

  it('A claim while the swap back to USDS is paused is refused, and claims once it reopens', async () => {
    // The dev server signs the burn once this attester is on the fork.
    await enableCctpTestAttester();
    const bridge = new BridgePage();
    await bridge.prepare(SOURCES.base);
    const account = await bridge.connectedAddress();
    const before = (await l1AccountState(account)).usds;

    await bridge.openReview(AMOUNT);
    await expectRow(bridge, 'Bridge type', 'CCTP');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    await bridge.expectEthereumStatus('Ready to claim', 90_000);

    const url = await forkRpcUrl(NetworkName.mainnet);
    await setForkCallStubs(url, [wrapperTinStub()]);
    await clearSent();
    const { nonce } = await l1AccountState(account);
    await bridge.claim();
    await expectVisible(bridge, 'CCTP is paused.', 90_000);
    if ((await sentTo()).includes(getAddress(MESSAGE_TRANSMITTER_V2))) {
      throw new Error('The claim was sent while the swap was paused');
    }
    if ((await l1AccountState(account)).nonce !== nonce) throw new Error('The paused claim used a nonce');
    await bridge.clickTestId('transaction-modal-close');
    await bridge.expectEthereumStatus('Ready to claim', 30_000);

    await clearForkCallStubs();
    await bridge.claim();
    await bridge.expectSuccess('Funds claimed successfully!');
    await until(
      async () => (await l1AccountState(account)).usds - before === parseUnits(AMOUNT, 18),
      30_000,
      'Ethereum USDS did not increase by 2'
    );
  });
});

/**
 * The card is the SkyLink withdrawal. Arbitrum's fork can deliver it before this read,
 * so Claimed is the same bridge.
 */
async function expectSkyLinkCard(bridge: BridgePage, action: 'Prove' | 'Finalize', network: CctpL2NetworkId) {
  let status = '';
  await browser
    .waitUntil(
      async () => {
        status = await bridge.cardStatus('Ethereum');
        if (network === 'arbitrum') return status === 'Pending' || status === 'Claimed';
        return status === 'Pending';
      },
      { timeout: 60_000, interval: 1_000 }
    )
    .catch(() => {
      throw new Error(`Ethereum card did not become Pending. Status was "${status}"`);
    });
  const text = await bridge.cardText('Ethereum');
  if (!text.includes('SkyLink')) throw new Error(`Card was "${text}"`);
  if (status === 'Pending' && (await bridge.cardAction('Ethereum')) !== action) {
    throw new Error(`Action was "${await bridge.cardAction('Ethereum')}"`);
  }
}
