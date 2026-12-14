/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useStUsdsWithdrawBalances } from './useStUsdsWithdrawBalances';
import { StUsdsDirection, StUsdsProviderType } from './providers/types';

const WAD = 10n ** 18n;
// 100 shares worth 110 USDS.
const SHARES = 100n * WAD;
const ASSETS = 110n * WAD;

const h = vi.hoisted(() => ({
  selection: vi.fn(),
  selectedProvider: 'native',
  nativeMax: 0n,
  liquidity: 0n
}));

vi.mock('./useStUsdsData', () => ({
  useStUsdsData: () => ({
    data: {
      userStUsdsBalance: SHARES,
      userSuppliedUsds: ASSETS,
      userMaxWithdrawBuffered: h.nativeMax,
      availableLiquidityBuffered: h.liquidity
    },
    isLoading: false,
    error: null
  })
}));

vi.mock('./providers/useStUsdsProviderSelection', () => ({
  useStUsdsProviderSelection: (params: unknown) => {
    h.selection(params);
    return { selectedProvider: h.selectedProvider, isLoading: false };
  }
}));

vi.mock('./providers/useCurveQuote', () => ({
  useCurveQuote: () => ({ data: { usdsAmount: 108n * WAD }, isLoading: false })
}));

describe('useStUsdsWithdrawBalances', () => {
  beforeEach(() => {
    h.nativeMax = ASSETS;
    h.liquidity = 1_000_000n * WAD;
  });

  it("selects the route on the position's USDS value, not its share balance", () => {
    renderHook(() => useStUsdsWithdrawBalances());

    expect(h.selection).toHaveBeenLastCalledWith({
      direction: StUsdsDirection.WITHDRAW,
      amount: ASSETS,
      userStUsdsBalance: SHARES
    });
  });

  it('keeps the amount within a native max read a block earlier, when liquidity covers the position', () => {
    // maxWithdraw from the previous block: a block's yield under the value.
    h.nativeMax = ASSETS - 1_000n;
    renderHook(() => useStUsdsWithdrawBalances());

    expect(h.selection).toHaveBeenLastCalledWith(expect.objectContaining({ amount: ASSETS - 1_000n }));
  });

  it('selects on the full value when native liquidity does not cover the position', () => {
    h.liquidity = 60n * WAD;
    h.nativeMax = 60n * WAD;
    renderHook(() => useStUsdsWithdrawBalances());

    expect(h.selection).toHaveBeenLastCalledWith(expect.objectContaining({ amount: ASSETS }));
  });

  it('reports the native balance on the native route and the Curve max on the Curve route', () => {
    h.selectedProvider = StUsdsProviderType.NATIVE;
    expect(renderHook(() => useStUsdsWithdrawBalances()).result.current.effectiveBalance).toBe(ASSETS);

    h.selectedProvider = StUsdsProviderType.CURVE;
    expect(renderHook(() => useStUsdsWithdrawBalances()).result.current.effectiveBalance).toBe(108n * WAD);
  });
});
