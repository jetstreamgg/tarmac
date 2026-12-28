import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useConnection } from 'wagmi';
import { PENDLE_MARKETS } from './constants';
import { parsePendleClaimableRewards } from './helpers';
import type { PendleClaimableReward } from './pendle';
import { fetchPendleMerkleRewards } from './pendleApiClient';

/** Claimable boost rewards per market, keyed by `marketAddress` as in PENDLE_MARKETS. */
export type PendleClaimableRewardsByMarket = Record<string, PendleClaimableReward[]>;

/**
 * The connected wallet's claimable boost rewards for every market in
 * PENDLE_MARKETS (APP-717), from one call to Pendle's merkle rewards endpoint.
 * Amounts only: the claim itself is prepared by `usePendleRewardClaims`.
 *
 * Cached like the Merkl rewards read: fresh for two minutes, then refetched
 * when the tab regains focus. Pendle's own indexing lags a claim, so after one
 * the list can show the old amount for a while.
 *
 * `data` stays undefined until the read resolves and after a failed one.
 * Callers then show no rewards at all, not a dash: the reward is an extra on
 * the position card, never a reason to show an error or to imply there is
 * nothing to claim. `isError` tells the two apart.
 */
export function usePendleClaimableRewards(): {
  data: PendleClaimableRewardsByMarket | undefined;
  isError: boolean;
} {
  const { address } = useConnection();
  const { data: entries, isError } = useQuery({
    queryKey: ['pendle-merkle-rewards', address?.toLowerCase()],
    queryFn: () => fetchPendleMerkleRewards(address!),
    enabled: !!address,
    staleTime: 2 * 60 * 1000,
    gcTime: 5 * 60 * 1000
  });

  const data = useMemo(() => {
    if (!entries) return undefined;
    const byMarket: PendleClaimableRewardsByMarket = {};
    for (const market of PENDLE_MARKETS) {
      byMarket[market.marketAddress] = parsePendleClaimableRewards(entries, market.marketAddress);
    }
    return byMarket;
  }, [entries]);

  return { data, isError: isError && !data };
}
