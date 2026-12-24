import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ADDRESS = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266' as const;
const MAINNET = 1;
const BASE = 8453;

const h = vi.hoisted(() => ({
  chainId: 1,
  maxWithdraw: undefined as bigint | undefined,
  susds: undefined as bigint | undefined
}));

const read = (data?: unknown) => ({ data, isLoading: false, error: null, refetch: () => {} });

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return { ...actual, useChainId: () => h.chainId, useConnection: () => ({ address: ADDRESS }) };
});
vi.mock('../generated', async importOriginal => {
  const actual = await importOriginal<typeof import('../generated')>();
  return {
    ...actual,
    useReadMcdPotChi: () => read(10n ** 27n),
    useReadMcdPotPie: () => read(10n ** 18n),
    useReadMcdPotDsr: () => read(10n ** 27n),
    useReadMcdPot: () => read(0n)
  };
});
vi.mock('./useReadSavingsUsds', async importOriginal => {
  const actual = await importOriginal<typeof import('./useReadSavingsUsds')>();
  return {
    ...actual,
    useReadSavingsUsds: ({ query }: { query: { enabled: boolean } }) =>
      read(query.enabled ? h.maxWithdraw : undefined)
  };
});
vi.mock('../tokens/useTokenBalance', () => ({
  // Only the sUSDS read passes `enabled`; the other is the USDS wallet balance.
  useTokenBalance: ({ enabled }: { enabled?: boolean }) =>
    read(enabled && h.susds !== undefined ? { value: h.susds } : undefined)
}));
// The L2 position's USDS value: still loading throughout.
vi.mock('../psm/usePreviewSwapExactIn', () => ({ usePreviewSwapExactIn: () => ({ value: 0n }) }));

import { useSavingsData } from './useSavingsData';

const render = () => renderHook(() => useSavingsData()).result.current;

describe('useSavingsData hasPosition', () => {
  beforeEach(() => {
    h.maxWithdraw = undefined;
    h.susds = undefined;
  });

  it.each([MAINNET, BASE])('is unknown, not false, while the balance is unread (chain %i)', chainId => {
    h.chainId = chainId;
    const { data, hasPosition } = render();

    expect(data?.userSavingsBalance).toBe(0n);
    expect(hasPosition).toBeUndefined();
  });

  it.each([
    [0n, false],
    [1n, true]
  ])('follows maxWithdraw on mainnet (%s)', (value, expected) => {
    h.chainId = MAINNET;
    h.maxWithdraw = value;
    expect(render().hasPosition).toBe(expected);
  });

  it.each([
    [0n, false],
    [1n, true]
  ])('follows the sUSDS balance on an L2, before its USDS value lands (%s)', (value, expected) => {
    h.chainId = BASE;
    h.susds = value;
    expect(render().hasPosition).toBe(expected);
  });
});
