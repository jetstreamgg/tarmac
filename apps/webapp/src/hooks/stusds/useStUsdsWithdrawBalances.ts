import { useMemo } from 'react';
import { useStUsdsData } from './useStUsdsData';
import { useStUsdsProviderSelection } from './providers/useStUsdsProviderSelection';
import { useCurveQuote } from './providers/useCurveQuote';
import { StUsdsDirection, StUsdsProviderType } from './providers/types';

/**
 * Provides withdraw balance data using rate comparison for display and max button.
 */
export function useStUsdsWithdrawBalances() {
  const { data: stUsdsData, isLoading: isDataLoading, error: dataError } = useStUsdsData();
  const userStUsdsBalance = stUsdsData?.userStUsdsBalance ?? 0n;

  const nativeBalance = stUsdsData?.userSuppliedUsds;

  // The route for withdrawing the whole position. A withdraw amount is USDS,
  // so it is the position's value, not the share balance: the selection sets
  // it against the native max and liquidity, which are USDS too.
  //
  // The value and the native max are separate reads. When they land a block
  // apart the value is a block's yield above a max that covers the whole
  // position, which would read as "above the native max" and send Max through
  // Curve on a rate under the switch threshold. So while native liquidity
  // covers the position, the amount never exceeds the native max.
  const nativeMax = stUsdsData?.userMaxWithdrawBuffered ?? 0n;
  const liquidityCoversPosition =
    nativeBalance !== undefined && (stUsdsData?.availableLiquidityBuffered ?? 0n) >= nativeBalance;
  const positionAmount =
    liquidityCoversPosition && nativeMax > 0n && nativeMax < nativeBalance
      ? nativeMax
      : (nativeBalance ?? 0n);

  const providerSelection = useStUsdsProviderSelection({
    direction: StUsdsDirection.WITHDRAW,
    amount: positionAmount,
    userStUsdsBalance
  });

  const { data: curveMaxQuote, isLoading: isCurveLoading } = useCurveQuote({
    direction: StUsdsDirection.WITHDRAW,
    amount: 0n,
    userStUsdsBalance,
    isMax: true,
    enabled: userStUsdsBalance > 0n
  });

  const curveMaxWithdraw = curveMaxQuote?.usdsAmount;

  const effectiveBalance = useMemo(() => {
    if (providerSelection.selectedProvider === StUsdsProviderType.CURVE) {
      return curveMaxWithdraw ?? nativeBalance ?? 0n;
    }
    return nativeBalance ?? 0n;
  }, [providerSelection.selectedProvider, curveMaxWithdraw, nativeBalance]);

  return {
    effectiveBalance,
    curveMaxWithdraw,
    nativeBalance,
    userStUsdsBalance,
    selectedProvider: providerSelection.selectedProvider,
    isLoading: isDataLoading || providerSelection.isLoading || isCurveLoading,
    error: dataError
  };
}
