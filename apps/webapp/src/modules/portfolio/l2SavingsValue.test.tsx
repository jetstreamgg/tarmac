import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  multicall3Abi,
  numberToHex,
  parseAbi,
  toFunctionSelector,
  type Hex
} from 'viem';
import { arbitrum, base } from 'viem/chains';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createConfig, WagmiProvider } from 'wagmi';
import { usePreviewSwapExactIn } from '@/hooks/psm/usePreviewSwapExactIn';
import { TOKENS } from '@/hooks/tokens/tokens.constants';
import { useMultiChainSavingsBalances } from '@/hooks/savings/useMultiChainSavingsBalances';

// An L2 position's USDS value is a second read, keyed by the sUSDS amount, so
// every transaction starts a new one. wagmi and the hooks are real; only the node
// is fake, and it answers a preview only once the test lets it.

const ALICE = '0x00000000000000000000000000000000000000aa' as const;
const BOB = '0x00000000000000000000000000000000000000bb' as const;

const PREVIEW_ABI = parseAbi([
  'function previewSwapExactIn(address assetIn, address assetOut, uint256 amountIn) view returns (uint256)'
]);
const PREVIEW_SWAP = toFunctionSelector(PREVIEW_ABI[0]);
const AGGREGATE3 = toFunctionSelector('aggregate3((address target, bool allowFailure, bytes callData)[])');

let balances: Record<string, bigint>;
let preview: 'answer' | 'hang' | 'fail';

const word = (value: bigint | number) => numberToHex(value, { size: 32 });

const answer = async (data: Hex, chainId: number): Promise<Hex> => {
  if (data.startsWith(PREVIEW_SWAP)) {
    if (preview === 'hang') await new Promise(() => {});
    if (preview === 'fail') throw new Error('RPC down');
    // 1 sUSDS is worth 2 USDS.
    return word(decodeFunctionData({ abi: PREVIEW_ABI, data }).args[2] * 2n);
  }
  const call = decodeFunctionData({ abi: erc20Abi, data });
  if (call.functionName === 'decimals') return word(18);
  if (call.functionName === 'balanceOf') {
    return word(balances[`${call.args[0].toLowerCase()}:${chainId}`] ?? 0n);
  }
  throw new Error(`unexpected ${call.functionName}`);
};

const transport = (chainId: number) =>
  custom(
    {
      request: async ({ method, params }: { method: string; params?: unknown }) => {
        if (method !== 'eth_call') throw new Error(`unexpected ${method}`);
        const { data } = (params as [{ data: Hex }])[0];
        if (!data.startsWith(AGGREGATE3)) return answer(data, chainId);
        const calls = decodeFunctionData({ abi: multicall3Abi, data }).args![0] as readonly {
          callData: Hex;
        }[];
        return encodeFunctionResult({
          abi: multicall3Abi,
          functionName: 'aggregate3',
          result: await Promise.all(
            calls.map(async ({ callData }) => ({
              success: true,
              returnData: await answer(callData, chainId)
            }))
          )
        });
      }
    },
    { retryCount: 0 }
  );

function setup() {
  const config = createConfig({
    chains: [base, arbitrum],
    transports: { [base.id]: transport(base.id), [arbitrum.id]: transport(arbitrum.id) },
    storage: null
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
  // Not awaited to the end: a preview may be hanging on purpose.
  const refetch = () => act(async () => void client.invalidateQueries());
  return { wrapper, refetch };
}

function renderBalances() {
  const { wrapper, refetch } = setup();
  // Every value ever rendered: a one-frame drop to zero is the bug.
  const seen: (bigint | undefined)[] = [];
  const { result, rerender } = renderHook(
    ({ address, chainIds }: { address: `0x${string}`; chainIds: number[] }) => {
      const balances = useMultiChainSavingsBalances({ address, chainIds });
      seen.push(balances.data?.[chainIds[0]]);
      return balances;
    },
    { wrapper, initialProps: { address: ALICE as `0x${string}`, chainIds: [base.id as number] } }
  );
  return { result, rerender, refetch, seen };
}

beforeEach(() => {
  balances = { [`${ALICE}:${base.id}`]: 100n };
  preview = 'answer';
});
afterEach(cleanup);

describe('useMultiChainSavingsBalances: the USDS value of an L2 position', () => {
  it('keeps the last value while a changed balance is being valued', async () => {
    const { result, refetch, seen } = renderBalances();
    await waitFor(() => expect(result.current.data?.[base.id]).toBe(200n));

    seen.length = 0;
    balances[`${ALICE}:${base.id}`] = 60n;
    await refetch();
    await waitFor(() => expect(result.current.data?.[base.id]).toBe(120n));
    expect(new Set(seen)).toEqual(new Set([200n, 120n]));
  });

  it('reads zero after a full withdrawal, whatever happens to the preview', async () => {
    const { result, refetch } = renderBalances();
    await waitFor(() => expect(result.current.data?.[base.id]).toBe(200n));

    preview = 'hang';
    balances[`${ALICE}:${base.id}`] = 0n;
    await refetch();
    await waitFor(() => expect(result.current.hasPosition).toBe(false));
    expect(result.current.data?.[base.id]).toBe(0n);
  });

  it("never shows one wallet another wallet's value", async () => {
    balances[`${BOB}:${base.id}`] = 7n;
    const { result, rerender, seen } = renderBalances();
    await waitFor(() => expect(result.current.data?.[base.id]).toBe(200n));

    preview = 'hang';
    seen.length = 0;
    rerender({ address: BOB, chainIds: [base.id] });
    await waitFor(() => expect(result.current.hasPosition).toBe(true));
    expect(new Set(seen)).toEqual(new Set([0n]));
  });

  it("never shows one chain another chain's value", async () => {
    const { result, rerender } = renderHook(
      ({ chainId }: { chainId: number }) =>
        usePreviewSwapExactIn(100n, TOKENS.susds, TOKENS.usds, chainId, ALICE),
      { wrapper: setup().wrapper, initialProps: { chainId: base.id as number } }
    );
    await waitFor(() => expect(result.current.value).toBe(200n));

    preview = 'hang';
    rerender({ chainId: arbitrum.id });
    expect(result.current).toMatchObject({ value: 0n, isLoading: true });
  });

  it('drops the old value once the new preview fails', async () => {
    const { result, refetch } = renderBalances();
    await waitFor(() => expect(result.current.data?.[base.id]).toBe(200n));

    preview = 'fail';
    balances[`${ALICE}:${base.id}`] = 60n;
    await refetch();
    await waitFor(() => expect(result.current.data?.[base.id]).toBe(0n));
    expect(result.current.hasPosition).toBe(true);
  });
});
