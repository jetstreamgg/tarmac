import { parseUnits } from 'viem';
import { chainId } from '@/utils/chainId';
import { getEtherscanLink } from '@/utils/getEtherscanLink';
import { watchDeposit } from '@/test/e2e/utils/bridgeFunds';
import { relayOpStackDeposit } from '@/test/e2e/utils/bridgeRelay';
import { BridgePage } from '../pages/BridgePage';
import { awaitDepositTxHash, poll } from '../pendingStore';
import { browser } from '@wdio/globals';

/** Deposits `amount` to OP Mainnet and relays it with too little gas, so the card asks for a Replay. */
async function depositNeedingReplay(amount: string) {
  const bridge = new BridgePage();
  await bridge.gotoConnected({ batch: true });
  await bridge.selectDestination('optimism');
  const account = await bridge.connectedAddress();
  const funds = await watchDeposit({ to: 'optimism', sender: account });
  await bridge.openReview(amount);
  await bridge.confirm();
  await bridge.expectSuccess('Bridge initiated!');
  const txHash = await awaitDepositTxHash('optimism');
  await funds.expectEscrowed(txHash, parseUnits(amount, 18));
  if (!(await relayOpStackDeposit('optimism', txHash, { gas: 150_000n })).includes('FailedRelayedMessage')) {
    throw new Error('The relay was not recorded as failed');
  }
  await bridge.expectCardStatus('OP Mainnet', 'Action needed', 90_000);
  return { bridge, funds, txHash };
}

async function noHorizontalScroll() {
  const overflows = await browser.execute(() => document.documentElement.scrollWidth > window.innerWidth);
  if (overflows) throw new Error('The page scrolls sideways');
}

describe('Bridge: activity and links', () => {
  it('Activity lists the bridge and its replay, each linking to its own chain', async () => {
    const { bridge, funds, txHash } = await depositNeedingReplay('1');
    const sourceHref = getEtherscanLink(chainId.tenderly, txHash, 'tx');
    const card = await bridge.card('OP Mainnet');
    const cardHref = await card?.$('a').getAttribute('href');
    if (cardHref !== sourceHref) throw new Error(`The card linked to ${cardHref}`);

    await bridge.clickCardAction('OP Mainnet');
    await bridge.expectSuccess('Replay sent!');
    await funds.expectArrived(parseUnits('1', 18));
    const replayHash = await browser.execute(() => {
      const entries = Object.keys(localStorage)
        .filter(key => key.startsWith('bridgePending:v1:') && !key.endsWith(':unreadable'))
        .flatMap(
          key =>
            JSON.parse(localStorage.getItem(key) ?? '[]') as {
              to: string;
              startedAt: number;
              actions: { txHash: string }[];
            }[]
        )
        .filter(entry => entry.to === 'optimism')
        .sort((a, b) => b.startedAt - a.startedAt);
      return entries[0]?.actions.at(-1)?.txHash ?? '';
    });
    if (!replayHash) throw new Error('The replay hash was not stored');

    await bridge.switchChain('Tenderly Mainnet');
    await bridge.openActivity();
    await poll(
      async () => (await bridge.count('bridge-activity-item-bridge')) === 1,
      30_000,
      'Activity did not list the bridge'
    );
    if (!(await bridge.text('bridge-activity-item-bridge')).includes('1.00'))
      throw new Error('Activity did not show 1.00');
    if ((await bridge.attribute('bridge-activity-item-bridge', 'href')) !== sourceHref) {
      throw new Error('The bridge row linked to the wrong chain');
    }
    if ((await bridge.count('bridge-activity-item-replay')) !== 1)
      throw new Error('Activity did not list the replay');
    if (
      (await bridge.attribute('bridge-activity-item-replay', 'href')) !==
      getEtherscanLink(chainId.optimism, replayHash, 'tx')
    ) {
      throw new Error('The replay row linked to the wrong chain');
    }
  });
});

describe('Bridge: mobile', () => {
  it('A deposit at the phone viewport: recipient and review as sheets, the card fits, the funds arrive', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('optimism');
    await noHorizontalScroll();
    await bridge.clickTestId('bridge-recipient-button');
    await bridge.expectSheet();
    await bridge.clickTestId('bridge-recipient-close');
    await poll(
      async () => (await bridge.count('bridge-recipient-input')) === 0,
      10_000,
      'The recipient sheet stayed open'
    );

    const account = await bridge.connectedAddress();
    const funds = await watchDeposit({ to: 'optimism', sender: account });
    await bridge.openReview('2');
    await bridge.expectSheet();
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    const txHash = await awaitDepositTxHash('optimism');
    await funds.expectEscrowed(txHash, parseUnits('2', 18));
    if (!(await relayOpStackDeposit('optimism', txHash)).includes('RelayedMessage'))
      throw new Error('The deposit did not relay');
    await bridge.expectCardStatus('OP Mainnet', 'Arrived', 60_000);
    await noHorizontalScroll();
    await funds.expectArrived(parseUnits('2', 18));
  });

  it('A replay at the phone viewport runs in a bottom sheet and delivers the funds', async () => {
    const { bridge, funds } = await depositNeedingReplay('1');
    await noHorizontalScroll();
    await bridge.clickCardAction('OP Mainnet');
    await bridge.expectSheet();
    await bridge.expectSuccess('Replay sent!');
    await funds.expectArrived(parseUnits('1', 18));
  });
});
