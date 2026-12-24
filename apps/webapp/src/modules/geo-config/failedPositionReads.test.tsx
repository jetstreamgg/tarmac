import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import {
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  multicall3Abi,
  numberToHex,
  toFunctionSelector,
  type Hex
} from 'viem';
import { arbitrum, base, mainnet, optimism, unichain } from 'viem/chains';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig, WagmiProvider } from 'wagmi';
import { connect } from 'wagmi/actions';
import { mock } from 'wagmi/connectors';
import {
  useEarnMarketplace,
  useErc4626VaultData,
  usePendleUserPtBalances,
  useRewardsSuppliedBalance,
  useSavingsData,
  useStUsdsData
} from '@/hooks';
import { PENDLE_MARKETS } from '@/hooks/pendle/constants';
import { useAllPendleUserAssets } from '@/hooks/pendle/useAllPendleUserAssets';
import { useMultiChainSavingsBalances } from '@/hooks/savings/useMultiChainSavingsBalances';
import {
  POSITION_RETRY_MS,
  PositionCardError,
  PositionCardSkeleton
} from '@/components/product/PositionCardSkeleton';

// What each product's position read reports when the RPC fails. wagmi, viem and
// the hooks are real; only the node behind them is fake, because how a failed
// request surfaces is the thing under test: some of these queries reject, others
// resolve with `failure` entries and no error.

const USER = '0xc12f7C1F2DCE119e2d0b77D65eC479Bfc32b0327' as const;
const VAULT = '0xE15fcC81118895b67b6647BBd393182dF44E11E0' as const;
const FARM = '0x173e314C7635B45322cd8Cb14f44b312e079F3af' as const;
const WAD = 10n ** 18n;

const BALANCE_OF = toFunctionSelector('balanceOf(address)');
const MAX_WITHDRAW = toFunctionSelector('maxWithdraw(address)');
const DECIMALS = toFunctionSelector('decimals()');
const TOTAL_ASSETS = toFunctionSelector('totalAssets()');
const PREVIEW_SWAP = toFunctionSelector('previewSwapExactIn(address,address,uint256)');
const AGGREGATE3 = toFunctionSelector('aggregate3((address target, bool allowFailure, bytes callData)[])');

/** Selectors whose requests fail; a batch fails as a whole, as one HTTP request does. */
let failing: Hex[] = [];
/** Contracts whose own call fails while the rest of its batch succeeds. */
let revertingTargets: string[] = [];
let balance = WAD;
/** Requests the node has received. */
let requests = 0;

const selectorOf = (data: Hex) => data.slice(0, 10) as Hex;

const answer = (data: Hex): Hex => {
  const selector = selectorOf(data);
  if (selector === DECIMALS) return numberToHex(18, { size: 32 });
  if (selector === BALANCE_OF || selector === MAX_WITHDRAW) return numberToHex(balance, { size: 32 });
  return numberToHex(WAD, { size: 32 });
};

const request = async ({ method, params }: { method: string; params?: unknown }) => {
  if (method !== 'eth_call') throw new Error(`unexpected ${method}`);
  requests += 1;
  const { data } = (params as [{ data: Hex }])[0];
  if (selectorOf(data) !== AGGREGATE3) {
    if (failing.includes(selectorOf(data))) throw new Error('RPC down');
    return answer(data);
  }
  const { args } = decodeFunctionData({ abi: multicall3Abi, data });
  const calls = args![0] as readonly { target: Hex; callData: Hex }[];
  if (calls.some(call => failing.includes(selectorOf(call.callData)))) throw new Error('RPC down');
  return encodeFunctionResult({
    abi: multicall3Abi,
    functionName: 'aggregate3',
    result: calls.map(call =>
      revertingTargets.includes(call.target.toLowerCase())
        ? { success: false, returnData: '0x' as const }
        : { success: true, returnData: answer(call.callData) }
    )
  });
};

async function connectedWrapper(chainId: 1 | 8453 = mainnet.id) {
  const transport = custom({ request }, { retryCount: 0 });
  const config = createConfig({
    chains: [mainnet, base, arbitrum, optimism, unichain],
    connectors: [mock({ accounts: [USER] })],
    transports: {
      [mainnet.id]: transport,
      [base.id]: transport,
      [arbitrum.id]: transport,
      [optimism.id]: transport,
      [unichain.id]: transport
    },
    storage: null
  });
  await connect(config, { connector: config.connectors[0], chainId });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
  return { wrapper, client };
}

async function renderConnected<T>(hook: () => T, chainId: 1 | 8453 = mainnet.id) {
  const { wrapper, client } = await connectedWrapper(chainId);
  const { result } = renderHook(hook, { wrapper });
  const refetch = () => act(() => client.refetchQueries());
  return { result, refetch };
}

async function renderUiConnected(ui: ReactElement) {
  const { wrapper } = await connectedWrapper();
  return render(<I18nProvider i18n={i18n}>{ui}</I18nProvider>, { wrapper });
}

beforeEach(() => {
  failing = [];
  revertingTargets = [];
  balance = WAD;
  requests = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Pendle position read', () => {
  const market = PENDLE_MARKETS[0].marketAddress;

  it('reports a failed balance as unread, not as an empty one', async () => {
    failing = [BALANCE_OF];
    const { result, refetch } = await renderConnected(usePendleUserPtBalances);

    await waitFor(() => expect(result.current.unreadMarkets).toContain(market));
    // The trap: nothing else says the read failed.
    expect(result.current.error).toBeNull();
    expect(result.current.data?.[market]).toBe(0n);

    failing = [];
    await refetch();
    await waitFor(() => expect(result.current.unreadMarkets).toEqual([]));
    expect(result.current.data?.[market]).toBe(WAD);
  });

  it('reports a balance of zero as read', async () => {
    balance = 0n;
    const { result } = await renderConnected(usePendleUserPtBalances);

    await waitFor(() => expect(result.current.data?.[market]).toBe(0n));
    expect(result.current.unreadMarkets).toEqual([]);
  });

  it('keeps the last balance when a refetch fails', async () => {
    const { result, refetch } = await renderConnected(usePendleUserPtBalances);
    await waitFor(() => expect(result.current.data?.[market]).toBe(WAD));

    failing = [BALANCE_OF];
    await refetch();
    expect(result.current.data?.[market]).toBe(WAD);
    expect(result.current.unreadMarkets).toEqual([]);

    // Kept only until a read succeeds again.
    failing = [];
    balance = 0n;
    await refetch();
    await waitFor(() => expect(result.current.data?.[market]).toBe(0n));
  });
});

describe('Pendle positions across markets', () => {
  const market = PENDLE_MARKETS[0].marketAddress;

  it('keeps a failed balance unknown instead of reporting no position', async () => {
    failing = [BALANCE_OF];
    const { result, refetch } = await renderConnected(useAllPendleUserAssets);

    await waitFor(() => expect(result.current.unreadMarkets).toContain(market));
    expect(result.current.hasPosition).toBeUndefined();

    failing = [];
    await refetch();
    await waitFor(() => expect(result.current.hasPosition).toBe(true));
  });

  it('reports no position once every balance is read as zero', async () => {
    balance = 0n;
    const { result } = await renderConnected(useAllPendleUserAssets);
    await waitFor(() => expect(result.current.hasPosition).toBe(false));
  });
});

// What the Earn table, the Portfolio and the wallet drawer read.
describe('Earn marketplace positions', () => {
  it('leaves a Fixed Yield position unknown when its balance failed', async () => {
    balance = 0n;
    failing = [BALANCE_OF];
    const { result, refetch } = await renderConnected(useEarnMarketplace);

    const fixedRows = () => result.current.positionRows.filter(row => row.kind === 'fixed');
    await waitFor(() => expect(fixedRows().every(row => row.position === undefined)).toBe(true));
    expect(result.current.hasPosition).toBeUndefined();

    failing = [];
    await refetch();
    await waitFor(() => expect(result.current.hasPosition).toBe(false));
    expect(fixedRows().every(row => row.position?.totalUsd === 0)).toBe(true);
  });

  // The app loader settles no wallet's landing page while `isPositionsError` is
  // true, so one market nobody can read must not set it for everyone.
  it('does not fail every position when a single Fixed Yield market is unreadable', async () => {
    vi.stubGlobal('fetch', async () => new Response('[]'));
    balance = 0n;
    const [unreadable, ...readable] = PENDLE_MARKETS;
    expect(readable.length).toBeGreaterThan(0);
    revertingTargets = [unreadable.ptToken.toLowerCase()];
    const { result } = await renderConnected(useEarnMarketplace);

    await waitFor(() => expect(result.current.isPositionsLoading).toBe(false));
    for (const row of result.current.positionRows.filter(row => row.kind === 'fixed')) {
      expect(row.position?.totalUsd).toBe(row.address === unreadable.marketAddress ? undefined : 0);
    }
    expect(result.current.hasPosition).toBeUndefined();
    expect(result.current.isPositionsError).toBe(false);
  });

  // Nothing is known about Fixed Yield then: a holder's total would read as zero.
  it('fails the positions when no Fixed Yield market is readable', async () => {
    vi.stubGlobal('fetch', async () => new Response('[]'));
    balance = 0n;
    revertingTargets = PENDLE_MARKETS.map(market => market.ptToken.toLowerCase());
    const { result, refetch } = await renderConnected(useEarnMarketplace);

    await waitFor(() => expect(result.current.isPositionsLoading).toBe(false));
    expect(result.current.isPositionsError).toBe(true);

    revertingTargets = [];
    await refetch();
    await waitFor(() => expect(result.current.isPositionsError).toBe(false));
  });

  it('finds the position from the balances alone, before any USD value', async () => {
    failing = [MAX_WITHDRAW];
    const { result } = await renderConnected(useEarnMarketplace);
    await waitFor(() => expect(result.current.hasPosition).toBe(true));
  });

  // `hasPosition` means "something to withdraw" to Portfolio and the wallet
  // drawer. Rewards a full withdrawal left behind are only claimable, on the
  // farm's own page. Every unlisted read here, `earned` included, answers WAD.
  it('does not count farm rewards left to claim as a position', async () => {
    vi.stubGlobal('fetch', async () => new Response('[]'));
    balance = 0n;
    const { result } = await renderConnected(useEarnMarketplace);
    await waitFor(() => expect(result.current.hasPosition).toBe(false));
  });
});

describe('savings positions across chains', () => {
  const useBoth = () => useMultiChainSavingsBalances({ chainIds: [mainnet.id, base.id] });

  it("finds an L2 position before the sUSDS's USDS value is known", async () => {
    failing = [MAX_WITHDRAW, PREVIEW_SWAP];
    const { result } = await renderConnected(useBoth);

    await waitFor(() => expect(result.current.hasPosition).toBe(true));
    // The trap: the value reads as an empty position.
    expect(result.current.data?.[base.id]).toBe(0n);
  });

  it('stays unknown when one chain fails and the other is empty', async () => {
    balance = 0n;
    failing = [MAX_WITHDRAW];
    const { result } = await renderConnected(useBoth);

    await waitFor(() => expect(result.current.error).toBeTruthy());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.hasPosition).toBeUndefined();
  });
});

describe('vault position read', () => {
  const useVault = () => useErc4626VaultData({ vaultAddress: VAULT });

  it.each([
    ["the user's batch", BALANCE_OF],
    ["the vault's batch", TOTAL_ASSETS]
  ])('reports a failure of %s', async (_batch, selector) => {
    failing = [selector];
    const { result } = await renderConnected(useVault);

    await waitFor(() => expect(result.current.positionReadFailed).toBe(true));
    expect(result.current.hasPosition).toBeUndefined();
    expect(result.current.error).toBeNull();
  });

  it.each([
    [WAD, true],
    [0n, false]
  ])('reports a balance of %s', async (shares, hasPosition) => {
    balance = shares;
    const { result } = await renderConnected(useVault);

    await waitFor(() => expect(result.current.hasPosition).toBe(hasPosition));
    expect(result.current.positionReadFailed).toBe(false);
  });

  it('keeps the position when a refetch fails', async () => {
    const { result, refetch } = await renderConnected(useVault);
    await waitFor(() => expect(result.current.hasPosition).toBe(true));

    failing = [BALANCE_OF, TOTAL_ASSETS];
    await refetch();
    expect(result.current.hasPosition).toBe(true);
    expect(result.current.data?.userAssets).toBe(WAD);
    expect(result.current.positionReadFailed).toBe(false);
  });
});

describe('savings position read', () => {
  const READS: [string, 1 | 8453, Hex, boolean | undefined][] = [
    ['the mainnet balance', mainnet.id, MAX_WITHDRAW, undefined],
    ['the L2 sUSDS balance', base.id, BALANCE_OF, undefined],
    // The holder is known, but not what the sUSDS is worth.
    ["the L2 balance's USDS value", base.id, PREVIEW_SWAP, true]
  ];

  it.each(READS)('reports a failure of %s', async (_read, chainId, selector, hasPosition) => {
    failing = [selector];
    const { result } = await renderConnected(() => useSavingsData(), chainId);

    await waitFor(() => expect(result.current.positionReadFailed).toBe(true));
    expect(result.current.hasPosition).toBe(hasPosition);
  });

  it.each(READS)('keeps the position when a refetch of %s fails', async (_read, chainId, selector) => {
    const { result, refetch } = await renderConnected(() => useSavingsData(), chainId);
    await waitFor(() => expect(result.current.data?.userSavingsBalance).toBe(WAD));

    failing = [selector];
    await refetch();
    expect(result.current.hasPosition).toBe(true);
    expect(result.current.data?.userSavingsBalance).toBe(WAD);
    expect(result.current.positionReadFailed).toBe(false);
  });

  it('does not count an empty L2 balance as a failed preview', async () => {
    balance = 0n;
    failing = [PREVIEW_SWAP];
    const { result } = await renderConnected(() => useSavingsData(), base.id);

    await waitFor(() => expect(result.current.hasPosition).toBe(false));
    expect(result.current.positionReadFailed).toBe(false);
  });
});

// These two queries reject, so react-query itself separates the cases.
describe('rewards and stUSDS position reads', () => {
  const useFarm = () => useRewardsSuppliedBalance({ contractAddress: FARM, address: USER, chainId: 1 });

  it.each([
    ['rewards', useFarm],
    ['stUSDS', () => useStUsdsData()]
  ])('%s: errors without data on a first failure, keeps data on a later one', async (_name, hook) => {
    failing = [BALANCE_OF];
    const { result, refetch } = await renderConnected<{ data?: unknown; error: unknown }>(hook);
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.data).toBeUndefined();

    failing = [];
    await refetch();
    await waitFor(() => expect(result.current.data).toBeDefined());

    failing = [BALANCE_OF];
    await refetch();
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.data).toBeDefined();
  });
});

// The error card asks again on its own, so a read that comes back replaces it
// without a reload. The slot below is a product card's own three-way choice.
describe('a failed position read behind the error card', () => {
  i18n.load('en', {});
  i18n.activate('en');

  function FarmSlot() {
    const { data, error, mutate } = useRewardsSuppliedBalance({
      contractAddress: FARM,
      address: USER,
      chainId: 1
    });
    if (data === undefined && error) return <PositionCardError onRetry={mutate} />;
    if (data === undefined) return <PositionCardSkeleton />;
    return <span data-testid="position">{String(data)}</span>;
  }

  const pass = (intervals = 1) => act(() => vi.advanceTimersByTime(POSITION_RETRY_MS * intervals));
  /** Lets a request that was just sent, if any, reach the node. */
  const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 50)));

  beforeEach(() => {
    // Only the card's pace is faked: wagmi and react-query run on real time.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  it('retries while the read keeps failing, then shows the position and stops', async () => {
    failing = [BALANCE_OF];
    await renderUiConnected(<FarmSlot />);
    await waitFor(() => expect(screen.getByTestId('position-card-error')).toBeTruthy());
    await settle();
    const failed = requests;

    // Still down: asked again, once, and the card stays.
    await pass();
    await waitFor(() => expect(requests).toBe(failed + 1));
    await settle();
    expect(screen.getByTestId('position-card-error')).toBeTruthy();

    failing = [];
    await pass();
    await waitFor(() => expect(screen.getByTestId('position').textContent).toBe(String(WAD)));
    expect(screen.queryByTestId('position-card-error')).toBeNull();

    const recovered = requests;
    await pass(5);
    await settle();
    expect(requests).toBe(recovered);
  });

  it('stops retrying when the card unmounts', async () => {
    failing = [BALANCE_OF];
    const { unmount } = await renderUiConnected(<FarmSlot />);
    await waitFor(() => expect(screen.getByTestId('position-card-error')).toBeTruthy());
    await settle();
    const failed = requests;

    unmount();
    await pass(5);
    await settle();
    expect(requests).toBe(failed);
  });

  it('adds no request when nothing failed', async () => {
    await renderUiConnected(<FarmSlot />);
    await waitFor(() => expect(screen.getByTestId('position')).toBeTruthy());
    await settle();
    const loaded = requests;

    await pass(5);
    await settle();
    expect(requests).toBe(loaded);
  });
});
