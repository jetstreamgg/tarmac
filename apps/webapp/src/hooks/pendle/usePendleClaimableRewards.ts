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
 * Read-only: the claim happens on Pendle's dashboard.
 *
 * Pendle pays the campaign out weekly, so the amount moves at most once a
 * week from our side; the long stale time reflects that. A wallet that claims
 * on Pendle and comes back sees the old amount until the next refetch.
 *
 * A failed read leaves `data` undefined and callers show nothing: the reward
 * is an extra on the position card, never a reason to show an error.
 */
export function usePendleClaimableRewards(): { data: PendleClaimableRewardsByMarket | undefined } {
  const { address } = useConnection();
  const { data: entries } = useQuery({
    queryKey: ['pendle-merkle-rewards', address?.toLowerCase()],
    queryFn: () => fetchPendleMerkleRewards(address!),
    enabled: !!address,
    staleTime: 5 * 60_000
  });

  const data = useMemo(() => {
    if (!entries) return undefined;
    const byMarket: PendleClaimableRewardsByMarket = {};
    for (const market of PENDLE_MARKETS) {
      byMarket[market.marketAddress] = parsePendleClaimableRewards(entries, market.marketAddress);
    }
    return byMarket;
  }, [entries]);

  return { data };
}
