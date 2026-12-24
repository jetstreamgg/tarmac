import { useMemo } from 'react';
import { useReadContracts, useChainId, useConnection } from 'wagmi';
import { erc20Abi } from 'viem';
import { familyMainnetId } from '@/utils';
import { ZERO_ADDRESS } from '../constants';
import { keepLastSuccess } from '../shared/keepLastSuccess';
import { PENDLE_MARKETS } from './constants';
import { PendleUserPtBalances, PendleUserPtBalancesHook } from './pendle';

/**
 * Hook for fetching the user's PT balance across every market in PENDLE_MARKETS.
 *
 * Returns a record keyed by `marketAddress` exactly as it appears in
 * PENDLE_MARKETS. Consumers should look up balances using the same config
 * entries (e.g. `balances[market.marketAddress]`). Markets the user does not
 * hold are present with `0n`, and so are those whose balance never loaded:
 * `unreadMarkets` tells the two apart. A failed refetch keeps the last balance.
 * Drives:
 *   - "My positions" filter on the overview list
 *   - Matured-market hide-unless-held rule
 *   - Balances widget aggregation
 */
export function usePendleUserPtBalances(): PendleUserPtBalancesHook {
  const { address: userAddress } = useConnection();
  const connectedChainId = useChainId();
  const chainIdToUse = familyMainnetId(connectedChainId);

  const { data, isLoading, error, refetch } = useReadContracts({
    contracts: PENDLE_MARKETS.map(market => ({
      address: market.ptToken,
      abi: erc20Abi,
      chainId: chainIdToUse,
      functionName: 'balanceOf' as const,
      args: [userAddress || ZERO_ADDRESS] as const
    })),
    query: {
      enabled: !!userAddress,
      structuralSharing: keepLastSuccess
    }
  });

  const parsed = useMemo(() => {
    if (!data) return undefined;
    const balances = {} as PendleUserPtBalances;
    PENDLE_MARKETS.forEach((market, idx) => {
      const result = data[idx];
      balances[market.marketAddress] = result?.status === 'success' ? result.result : 0n;
    });
    return balances;
  }, [data]);

  const unreadMarkets = useMemo(
    () =>
      PENDLE_MARKETS.filter((_, idx) => (data ? data[idx]?.status !== 'success' : !!error)).map(
        market => market.marketAddress
      ),
    [data, error]
  );

  return {
    isLoading,
    data: parsed,
    unreadMarkets,
    error,
    mutate: refetch,
    dataSources: []
  };
}
