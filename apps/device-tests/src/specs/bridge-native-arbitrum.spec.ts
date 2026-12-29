import { browser } from '@wdio/globals';
import {
  decodeAbiParameters,
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  parseEther,
  parseUnits,
  type Address,
  type Hex
} from 'viem';
import {
  arbitrumOutboundCalldata,
  arbitrumRedeemGas
} from '@/modules/bridge/adapters/nativeDeposit/arbitrum';
import { l1ToL2Alias } from '@/modules/bridge/adapters/nativeDeposit/arbitrumQuote';
import {
  ARBITRUM_DEPOSIT,
  L1_USDS,
  arbRetryableTxAbi
} from '@/modules/bridge/adapters/nativeDeposit/contracts';
import { relayArbitrumDeposit } from '@/test/e2e/utils/arbitrumShim';
import { watchDeposit } from '@/test/e2e/utils/bridgeFunds';
import { arbitrumSubmissionFee, l2UsdsBalance } from '@/test/e2e/utils/bridgeRelay';
import { NetworkName } from '@/test/e2e/utils/constants';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { rpcAt } from '@/test/e2e/utils/rpcShim';
import { BridgePage } from '../pages/BridgePage';
import { enableArbitrumShim, resetRpcShim } from '../pageRpc';
import { awaitDepositTxHash } from '../pendingStore';

// APP-613. Ethereum to Arbitrum native deposits. The L1 deposit and the L2 mint are real.
// The fork cannot create a retryable ticket, so the page shim plays that part.

const ceil = (value: bigint, numerator: bigint, denominator: bigint) =>
  (value * numerator + denominator - 1n) / denominator;

const sanitize = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
};

const mintEstimate = async (data: Hex) => {
  try {
    const rpc = rpcAt(await getRpcUrlFromFile(NetworkName.arbitrum));
    return BigInt(
      await rpc('eth_estimateGas', [
        { from: l1ToL2Alias(ARBITRUM_DEPOSIT.l1Gateway), to: ARBITRUM_DEPOSIT.l2Gateway, data }
      ])
    );
  } catch (error) {
    return sanitize(error);
  }
};

const seen = async () => {
  const recorded = await browser.execute(() => window.__arbitrumShimApi?.readSeen());
  if (!recorded) throw new Error('Arbitrum shim is not installed');
  return recorded;
};

const registerRelay = async (relayed: Awaited<ReturnType<typeof relayArbitrumDeposit>>) => {
  const body = JSON.stringify({
    ticket: { ticketId: relayed.ticket.ticketId, data: relayed.ticket.data },
    minted: relayed.minted,
    receipt: relayed.receipt
  });
  const registered = await browser.execute(async (json: string) => {
    const api = window.__arbitrumShimApi;
    if (!api) return false;
    await api.registerRelay(json);
    return true;
  }, body);
  if (!registered) throw new Error('Arbitrum shim is not installed');
};

const setTicketTimeout = async (ticketId: Hex, seconds: bigint | undefined) => {
  await browser.execute(
    async (id: string, lifetime: string) => {
      const api = window.__arbitrumShimApi;
      if (!api) throw new Error('Arbitrum shim is not installed');
      await api.setTicketTimeout(id, lifetime === '' ? null : lifetime);
    },
    ticketId,
    seconds === undefined ? '' : seconds.toString()
  );
};

const redeemElsewhere = async (ticketId: Hex) => {
  const minted = await browser.execute(async (id: string) => {
    const api = window.__arbitrumShimApi;
    if (!api) throw new Error('Arbitrum shim is not installed');
    return api.redeemElsewhere(id);
  }, ticketId);
  if (!minted) throw new Error('The redeem from another wallet did not mint');
};

const cardField = async (testId: string) =>
  browser.execute((id: string) => {
    const cards = [...document.querySelectorAll('[data-testid="pending-bridge-card"]')];
    const card = cards.find(el => (el.textContent ?? '').includes('Arbitrum One'));
    const node = card?.querySelector(`[data-testid="${id}"]`);
    return {
      text: (node?.textContent ?? '').replace(/\s+/g, ' ').trim(),
      href: node instanceof HTMLElement ? (node.getAttribute('href') ?? '') : '',
      present: node instanceof HTMLElement
    };
  }, testId);

const deposit = async (bridge: BridgePage, amount: string) => {
  await bridge.openReview(amount);
  await bridge.confirm();
  await bridge.expectSuccess('Bridge initiated!');
  await bridge.expectCardStatus('Arbitrum One', 'Pending', 30_000);
  return awaitDepositTxHash('arbitrum');
};

const open = async (bridge: BridgePage) => {
  await resetRpcShim();
  try {
    await enableArbitrumShim(await getRpcUrlFromFile(NetworkName.arbitrum));
  } catch (error) {
    sanitize(error);
  }
  await bridge.gotoConnected({ batch: true });
  await bridge.selectDestination('arbitrum');
};

describe('Bridge: Ethereum to Arbitrum native deposits', () => {
  it('The ticket is priced with Sky margins over the Arbitrum estimates, and the card follows its auto-redeem to Arrived', async () => {
    const bridge = new BridgePage();
    await open(bridge);
    const account = await bridge.connectedAddress();
    const amount = parseUnits('2', 18);
    const before = await l2UsdsBalance('arbitrum', account);
    const funds = await watchDeposit({ to: 'arbitrum', sender: account });
    const txHash = await deposit(bridge, '2');
    await funds.expectEscrowed(txHash, amount);
    const outbound = arbitrumOutboundCalldata({ from: account, to: account, amount });

    const recorded = await seen();
    const estimate = recorded.estimates.at(-1);
    if (!estimate) throw new Error('The ticket was not priced');
    const [from, value, to, l2CallValue, excessRefund, callValueRefund, callData] = estimate.args;
    if (
      !isAddressEqual(String(from) as Address, ARBITRUM_DEPOSIT.l1Gateway) ||
      value !== parseEther('1').toString() ||
      !isAddressEqual(String(to) as Address, ARBITRUM_DEPOSIT.l2Gateway) ||
      l2CallValue !== '0' ||
      !isAddressEqual(String(excessRefund) as Address, account) ||
      !isAddressEqual(String(callValueRefund) as Address, account) ||
      callData !== outbound
    ) {
      throw new Error('The ticket estimate was not the Sky deposit');
    }

    await bridge.expectCardStatus('Arbitrum One', 'Pending', 30_000);
    const relayed = await relayArbitrumDeposit(txHash).catch(error => sanitize(error));
    if (!relayed.minted) throw new Error('The auto-redeem did not mint');
    if (relayed.ticket.data !== outbound) throw new Error('The ticket did not carry the mint');
    await registerRelay(relayed);

    const [l1Token, refundTo, recipient, sent, maxGas, gasPriceBid, extra] = relayed.deposit
      .args as readonly [Address, Address, Address, bigint, bigint, bigint, Hex];
    const [maxSubmissionCost, extraData] = decodeAbiParameters(
      [{ type: 'uint256' }, { type: 'bytes' }],
      extra
    );
    let submissionFee = 0n;
    try {
      submissionFee = await arbitrumSubmissionFee(outbound, relayed.blockNumber);
    } catch (error) {
      sanitize(error);
    }
    if (!isAddressEqual(getAddress(relayed.deposit.to), ARBITRUM_DEPOSIT.l1Gateway))
      throw new Error('The deposit was not sent to the Arbitrum gateway');
    if (
      !isAddressEqual(l1Token, L1_USDS) ||
      !isAddressEqual(refundTo, account) ||
      !isAddressEqual(recipient, account) ||
      sent !== amount
    ) {
      throw new Error('The deposit did not refund and deliver to the sender');
    }
    if (maxGas !== ceil(BigInt(estimate.gas), 3n, 2n))
      throw new Error('The gas limit was not 1.5x the estimate');
    const price = recorded.gasPrices.at(-1);
    if (!price || gasPriceBid !== BigInt(price) * 2n)
      throw new Error('The gas price was not twice the quoted price');
    if (submissionFee <= 0n || maxSubmissionCost < submissionFee)
      throw new Error('The submission fee had no margin');
    if (extraData !== '0x') throw new Error('The deposit carried extra data');
    if (relayed.deposit.value !== maxSubmissionCost + maxGas * gasPriceBid)
      throw new Error('The deposit value was not the priced fee');

    await bridge.expectCardStatus('Arbitrum One', 'Arrived', 60_000);
    if ((await l2UsdsBalance('arbitrum', account)) - before !== amount)
      throw new Error('The USDS did not arrive');
    await funds.expectArrived(amount);
  });

  it('A failed auto-redeem asks for a Redeem that delivers the funds', async () => {
    const bridge = new BridgePage();
    await open(bridge);
    const account = await bridge.connectedAddress();
    const before = await l2UsdsBalance('arbitrum', account);
    const funds = await watchDeposit({ to: 'arbitrum', sender: account });
    const txHash = await deposit(bridge, '2');
    await funds.expectEscrowed(txHash, parseUnits('2', 18));
    const relayed = await relayArbitrumDeposit(txHash, { failAutoRedeem: true }).catch(error =>
      sanitize(error)
    );
    if (relayed.minted) throw new Error('The auto-redeem minted');
    await registerRelay(relayed);

    await bridge.expectCardStatus('Arbitrum One', 'Action needed', 60_000);
    const note = await cardField('pending-bridge-note');
    if (!note.text.includes('Redeem on Arbitrum within 6 days')) throw new Error(`Note was "${note.text}"`);
    if ((await cardField('pending-bridge-keepalive')).present) throw new Error('Extend was offered');
    const action = await cardField('pending-bridge-action');
    if (action.text !== 'Redeem') throw new Error(`Action was "${action.text}"`);

    await bridge.clickCardAction('Arbitrum One');
    await bridge.expectSuccess('Redeem sent!');
    const recorded = await seen();
    if (recorded.sent.length !== 1) throw new Error(`The wallet sent ${recorded.sent.length} ticket calls`);
    const [sentTx] = recorded.sent;
    if (sentTx.action !== 'redeem' || !isAddressEqual(getAddress(sentTx.from), account))
      throw new Error('The ticket call was not a redeem from the sender');
    if (
      sentTx.data !==
      encodeFunctionData({ abi: arbRetryableTxAbi, functionName: 'redeem', args: [relayed.ticket.ticketId] })
    ) {
      throw new Error('The redeem was for a different ticket');
    }
    if (BigInt(sentTx.gas) !== arbitrumRedeemGas(await mintEstimate(relayed.ticket.data)))
      throw new Error('The redeem gas was not the priced retry');

    await bridge.switchChain('Tenderly Mainnet');
    await bridge.expectCardStatus('Arbitrum One', 'Arrived', 60_000);
    if ((await l2UsdsBalance('arbitrum', account)) - before !== parseUnits('2', 18))
      throw new Error('The USDS did not arrive');
    await funds.expectArrived(parseUnits('2', 18));
  });

  it('A failed auto-redeem that another wallet redeems moves the card to Arrived, with nothing sent from here', async () => {
    const bridge = new BridgePage();
    await open(bridge);
    const account = await bridge.connectedAddress();
    const before = await l2UsdsBalance('arbitrum', account);
    const funds = await watchDeposit({ to: 'arbitrum', sender: account });
    const txHash = await deposit(bridge, '2');
    await funds.expectEscrowed(txHash, parseUnits('2', 18));
    const relayed = await relayArbitrumDeposit(txHash, { failAutoRedeem: true }).catch(error =>
      sanitize(error)
    );
    if (relayed.minted) throw new Error('The auto-redeem minted');
    await registerRelay(relayed);
    await bridge.expectCardStatus('Arbitrum One', 'Action needed', 60_000);

    await redeemElsewhere(relayed.ticket.ticketId);
    await bridge.expectCardStatus('Arbitrum One', 'Arrived', 120_000);
    if ((await cardField('pending-bridge-action')).present) throw new Error('Redeem stayed offered');
    if ((await seen()).sent.length !== 0) throw new Error('This wallet sent a ticket call');
    if ((await l2UsdsBalance('arbitrum', account)) - before !== parseUnits('2', 18))
      throw new Error('The USDS did not arrive');
    await funds.expectArrived(parseUnits('2', 18));
  });

  it('Near its deadline the ticket offers Extend, and the keepalive moves the deadline', async () => {
    const bridge = new BridgePage();
    await open(bridge);
    const account = await bridge.connectedAddress();
    const txHash = await deposit(bridge, '1');
    const relayed = await relayArbitrumDeposit(txHash, { failAutoRedeem: true }).catch(error =>
      sanitize(error)
    );
    await registerRelay(relayed);
    await setTicketTimeout(relayed.ticket.ticketId, 86_400n);

    let note = '';
    await browser
      .waitUntil(
        async () => {
          note = (await cardField('pending-bridge-note')).text;
          return note.includes('left to redeem');
        },
        { timeout: 60_000, interval: 1_000 }
      )
      .catch(() => {
        throw new Error(`Note was "${note}"`);
      });
    await bridge.clickTestId('pending-bridge-keepalive');
    await bridge.expectSuccess('Deadline extended!');
    const recorded = await seen();
    const calls = recorded.sent.map(({ action, from, data }) => ({
      action,
      from: getAddress(from),
      data
    }));
    if (
      calls.length !== 1 ||
      calls[0].action !== 'keepalive' ||
      !isAddressEqual(calls[0].from, account) ||
      calls[0].data !==
        encodeFunctionData({
          abi: arbRetryableTxAbi,
          functionName: 'keepalive',
          args: [relayed.ticket.ticketId]
        })
    ) {
      throw new Error('The ticket call was not a keepalive from the sender');
    }

    await bridge.switchChain('Tenderly Mainnet');
    await browser
      .waitUntil(
        async () => {
          note = (await cardField('pending-bridge-note')).text;
          return note.includes('Redeem on Arbitrum within 7 days');
        },
        { timeout: 60_000, interval: 1_000 }
      )
      .catch(() => {
        throw new Error(`Note was "${note}"`);
      });
    if ((await cardField('pending-bridge-keepalive')).present) throw new Error('Extend stayed offered');
    const action = await cardField('pending-bridge-action');
    if (action.text !== 'Redeem') throw new Error(`Action was "${action.text}"`);
  });

  it('An expired ticket says the funds were not delivered, links where to check, and offers no action', async () => {
    const bridge = new BridgePage();
    await open(bridge);
    const txHash = await deposit(bridge, '1');
    const relayed = await relayArbitrumDeposit(txHash, { failAutoRedeem: true }).catch(error =>
      sanitize(error)
    );
    await registerRelay(relayed);
    await setTicketTimeout(relayed.ticket.ticketId, undefined);

    await bridge.expectCardStatus('Arbitrum One', 'Expired', 60_000);
    const note = await cardField('pending-bridge-note');
    if (!note.text.includes('the funds were not delivered')) throw new Error(`Note was "${note.text}"`);
    const retryables = await cardField('pending-bridge-retryables-link');
    const link = new URL(retryables.href);
    if (link.searchParams.get('chainId') !== '42161' || link.searchParams.get('tx') !== txHash)
      throw new Error('The retryables link did not point at this deposit');
    if (!(await cardField('pending-bridge-support-link')).present) throw new Error('No support link');
    if ((await cardField('pending-bridge-action')).present) throw new Error('An action stayed offered');
    if ((await cardField('pending-bridge-keepalive')).present) throw new Error('Extend stayed offered');
    const cancel = await browser.execute(
      () => [...document.querySelectorAll('button')].filter(el => /cancel/i.test(el.textContent ?? '')).length
    );
    if (cancel !== 0) throw new Error('Cancel stayed offered');
  });
});
