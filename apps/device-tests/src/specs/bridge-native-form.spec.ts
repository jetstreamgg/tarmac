import { browser } from '@wdio/globals';
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  parseUnits,
  toFunctionSelector,
  type Address
} from 'viem';
import { L1_USDS, l1DepositBridge } from '@/modules/bridge/adapters/nativeDeposit/contracts';
import { NetworkName } from '@/test/e2e/utils/constants';
import { watchDeposit } from '@/test/e2e/utils/bridgeFunds';
import { relayOpStackDeposit } from '@/test/e2e/utils/bridgeRelay';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { setErc20Balance } from '@/test/e2e/utils/setBalance';
import { BridgePage } from '../pages/BridgePage';
import { failCallsIncluding, resetRpcShim, sentTransactions, setSendRules } from '../pageRpc';
import { awaitDepositTxHash, poll } from '../pendingStore';

// Form and route resolution, on the native deposit route. Writes go to OP Mainnet.
const IS_OPEN = toFunctionSelector('isOpen()').slice(2);
const BALANCE_OF = toFunctionSelector('balanceOf(address)').slice(2);

const approveData = (spender: Address, amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] });

async function approveOnFork(owner: Address, spender: Address, amount: bigint) {
  const response = await fetch(await getRpcUrlFromFile(NetworkName.mainnet), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_sendTransaction',
      params: [{ from: owner, to: L1_USDS, data: approveData(spender, amount) }]
    })
  });
  const { error } = (await response.json()) as { error?: { message: string } };
  if (error) throw new Error(`approve on fork failed: ${error.message}`);
}

describe('Bridge: form and route resolution', () => {
  it('Ethereum offers every live destination, an L2 source offers only Ethereum, and picking the destination as source swaps the pair', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.clickTestId('bridge-to-network');
    for (const network of ['base', 'optimism', 'unichain', 'arbitrum'] as const) {
      if ((await bridge.count(`bridge-to-network-${network}`)) < 1) {
        throw new Error(`Ethereum did not offer ${network}`);
      }
    }
    await bridge.clickTestId('bridge-to-network-base');
    await bridge.switchChain('Tenderly Base');
    await poll(
      async () =>
        (await bridge.text('bridge-from-network')).includes('Base') &&
        (await bridge.text('bridge-to-network')).includes('Ethereum'),
      30_000,
      'The source did not become Base to Ethereum'
    );
    await bridge.clickTestId('bridge-to-network');
    const options = await bridge.text('bridge-to-network-ethereum');
    if (!options.includes('Ethereum')) throw new Error('An L2 source offered something other than Ethereum');
    await bridge.fillAmount('1');
    await bridge.selectSource('ethereum');
    if (!(await bridge.text('bridge-from-network')).includes('Ethereum'))
      throw new Error('Source did not swap to Ethereum');
    if (!(await bridge.text('bridge-to-network')).includes('Base'))
      throw new Error('Destination did not swap to Base');
    const chain = await browser.execute(() => window.__MOCK_APP_CHAIN__?.().name ?? '');
    if (chain !== 'Tenderly Base') throw new Error(`Review was going to switch early, chain is ${chain}`);
    if ((await bridge.count('bridge-source-unavailable')) !== 0)
      throw new Error('Ethereum was marked unavailable');
    await poll(async () => bridge.reviewEnabled(), 30_000, 'Review stayed disabled after the swap');
  });

  it('A zero amount and an amount above the balance block Review', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('optimism');
    await bridge.fillAmount('0');
    if (await bridge.reviewEnabled()) throw new Error('Review was enabled for zero');
    await bridge.fillAmount('1000000000');
    if ((await bridge.text('bridge-error')) !== 'Insufficient funds')
      throw new Error('A huge amount was not rejected');
    if (await bridge.reviewEnabled()) throw new Error('Review was enabled above the balance');
  });

  it('A loading balance blocks Review, and an unreadable one says so', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    try {
      // Only balanceOf. Failing every call that mentions the account stops the wallet connecting.
      await failCallsIncluding(BALANCE_OF);
      await bridge.open();
      await bridge.connect({ batch: true });
      await bridge.selectDestination('optimism');
      await bridge.fillAmount('1');
      await poll(
        async () => (await bridge.text('bridge-balance-unknown')).includes("couldn't load your USDS balance"),
        60_000,
        'A failed balance read did not say so'
      );
      if (await bridge.reviewEnabled()) throw new Error('Review was enabled without a balance');
      if ((await bridge.text('bridge-from-balance')) !== 'Balance: –')
        throw new Error('The balance was not a placeholder');
      await failCallsIncluding('');
      await bridge.open();
      await bridge.connect({ batch: true });
      await poll(
        async () => /Balance: .*[1-9]/.test(await bridge.text('bridge-from-balance')),
        30_000,
        'The balance did not recover'
      );
    } finally {
      await failCallsIncluding('');
    }
  });

  it('The percent buttons fill exact amounts and never round above the balance', async () => {
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    const account = await bridge.connectedAddress();
    const balance = '3.333333333333333333';
    await setErc20Balance(L1_USDS, balance, 18, NetworkName.mainnet, account);
    await bridge.open();
    await bridge.connect({ batch: true });
    await bridge.selectDestination('optimism');
    const wei = parseUnits(balance, 18);
    // On a phone the chips hide once the amount is filled, so each one is clicked from an empty field.
    for (const percent of [25n, 50n, 100n]) {
      await bridge.fillAmount('');
      await bridge.clickTestId(`bridge-from-percent-${percent}`);
      const value = await bridge.amountValue();
      const expected = formatUnits((wei * percent) / 100n, 18);
      if (value !== expected) throw new Error(`${percent}% filled ${value}, expected ${expected}`);
    }
    if ((await bridge.count('bridge-error')) !== 0) throw new Error('An exact percent was over the balance');
    await poll(async () => bridge.reviewEnabled(), 30_000, 'Review stayed disabled for an exact balance');
  });

  it('Disconnected, balances show a placeholder and Review opens the connect flow', async () => {
    const bridge = new BridgePage();
    await bridge.open();
    if ((await bridge.text('bridge-from-balance')) !== 'Balance: –')
      throw new Error('A disconnected balance was not a placeholder');
    if ((await bridge.count('bridge-from-percent-100')) !== 0)
      throw new Error('Percent chips showed while disconnected');
    await bridge.fillAmount('1');
    if (!(await bridge.reviewEnabled())) throw new Error('Review was disabled before connect');
    await bridge.clickTestId('bridge-review-cta');
    await poll(
      async () => (await bridge.dialogText()).includes('Connect a wallet'),
      15_000,
      'Review did not open the connect flow'
    );
  });

  it('A wallet that moves to an L2 after Review sends nothing on the wrong chain', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('optimism');
    await bridge.openReview('1');
    await bridge.switchChain('Tenderly Base');
    await poll(
      async () => (await bridge.dialogText()).includes('This transaction was prepared on Tenderly Mainnet.'),
      30_000,
      'The review did not notice the chain change'
    );
    if ((await bridge.count('bridge-review-cta')) !== 0 && (await bridge.dialogText()).includes('Confirm')) {
      throw new Error('Confirm stayed available on the wrong chain');
    }
    if ((await sentTransactions()).length !== 0) throw new Error('The wrong chain sent a transaction');
  });

  it('A route gate that fails to read blocks Review with its message, and recovers once it reads', async () => {
    const bridge = new BridgePage();
    try {
      await failCallsIncluding(IS_OPEN);
      await bridge.gotoConnected({ batch: true });
      await bridge.selectDestination('optimism');
      await bridge.fillAmount('1');
      await poll(
        async () =>
          (await bridge.text('bridge-blocked')) === "We couldn't check this route. Try again in a moment.",
        60_000,
        'A failed gate read did not block Review'
      );
      if (await bridge.reviewEnabled())
        throw new Error('Review was enabled while the gate could not be read');
      await failCallsIncluding('');
      await poll(
        async () => (await bridge.count('bridge-blocked')) === 0,
        90_000,
        'The gate did not recover'
      );
      await poll(
        async () => bridge.reviewEnabled(),
        30_000,
        'Review stayed disabled after the gate recovered'
      );
    } finally {
      await failCallsIncluding('');
    }
  });

  it('A short allowance approves exactly the amount, then the bridge; a sufficient one skips the approve', async () => {
    await resetRpcShim();
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: false });
    const account = getAddress(await bridge.connectedAddress());
    const amount = parseUnits('1', 18);
    const spender = l1DepositBridge('optimism');
    await bridge.selectDestination('optimism');
    const short = await watchDeposit({ to: 'optimism', sender: account });
    await bridge.openReview('1');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    const first = await awaitDepositTxHash('optimism');
    const sent = await sentTransactions();
    const actual = sent.map(tx => getAddress(tx.to));
    const expected = [L1_USDS, spender].map(address => getAddress(address));
    if (actual.join() !== expected.join()) {
      throw new Error(`Short allowance sent ${actual.join(', ')}, expected ${expected.join(', ')}`);
    }
    if (sent[0].data !== approveData(spender, amount))
      throw new Error('The approve was not for the reviewed amount');
    await short.expectEscrowed(first, amount);
    if (!(await relayOpStackDeposit('optimism', first)).includes('RelayedMessage'))
      throw new Error('The first deposit did not relay');
    await short.expectArrived(amount);

    await approveOnFork(account, spender, amount);
    await resetRpcShim();
    await bridge.gotoConnected({ batch: false });
    await bridge.selectDestination('optimism');
    const enough = await watchDeposit({ to: 'optimism', sender: account });
    await bridge.openReview('1');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    await poll(
      async () => (await sentTransactions()).length === 1,
      30_000,
      'A sufficient allowance still sent an approve'
    );
    const only = (await sentTransactions())[0];
    if (getAddress(only.to) !== getAddress(spender)) throw new Error('The second send was not the deposit');
    const second = await awaitDepositTxHash('optimism', [first]);
    await enough.expectEscrowed(second, amount);
    if (!(await relayOpStackDeposit('optimism', second)).includes('RelayedMessage'))
      throw new Error('The second deposit did not relay');
    await enough.expectArrived(amount);
  });

  it('A batching wallet and a sequential wallet send the same calls', async () => {
    const runs: string[][] = [];
    for (const batch of [true, false]) {
      await resetRpcShim();
      const bridge = new BridgePage();
      await bridge.gotoConnected({ batch });
      const account = getAddress(await bridge.connectedAddress());
      await bridge.selectDestination('optimism');
      const funds = await watchDeposit({ to: 'optimism', sender: account });
      await bridge.openReview('1');
      await bridge.confirm();
      await bridge.expectSuccess('Bridge initiated!');
      await poll(
        async () => (await sentTransactions()).length === 2,
        30_000,
        'The deposit did not send two calls'
      );
      const txHash = await awaitDepositTxHash('optimism');
      await funds.expectEscrowed(txHash, parseUnits('1', 18));
      if (!(await relayOpStackDeposit('optimism', txHash)).includes('RelayedMessage'))
        throw new Error('The deposit did not relay');
      await funds.expectArrived(parseUnits('1', 18));
      runs.push((await sentTransactions()).map(tx => `${getAddress(tx.to)}:${tx.data}`));
    }
    if (runs[0].join('|') !== runs[1].join('|'))
      throw new Error('Batch and sequential wallets sent different calls');
  });

  it('Without ETH for gas, Review stays open and the send is refused as not sent', async () => {
    await resetRpcShim();
    await setSendRules([
      { action: 'error', code: -32000, message: 'insufficient funds for gas * price + value' }
    ]);
    const bridge = new BridgePage();
    await bridge.gotoConnected({ batch: true });
    await bridge.selectDestination('optimism');
    await bridge.openReview('1');
    await bridge.confirm();
    await poll(
      async () => {
        const dialog = await bridge.dialogText();
        return (
          dialog.includes('Transaction not sent') &&
          dialog.includes(
            "Your wallet doesn't have enough ETH to pay the network fee. Add ETH and try again."
          )
        );
      },
      60_000,
      'An out-of-gas send was not refused as not sent'
    );
    if ((await bridge.cardCount()) !== 0) throw new Error('A refused send left a card');
  });
});
