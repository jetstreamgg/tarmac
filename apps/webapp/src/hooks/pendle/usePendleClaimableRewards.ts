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
 * Cached like the Merkl rewards read: fresh for two minutes, then refetched
 * when the tab regains focus. The claim happens in another tab, so a wallet
 * coming back from Pendle's dashboard can see the old amount for up to that
 * long, and Pendle's own indexing lags a claim anyway.
 *
 * `data` stays undefined until the read resolves and after a failed one.
 * Callers then show no rewards at all, not a dash: the reward is an extra on
 * the position card, never a reason to show an error or to imply there is
 * nothing to claim.
 */
export function usePendleClaimableRewards(): { data: PendleClaimableRewardsByMarket | undefined } {
  const { address } = useConnection();
  const { data: entries } = useQuery({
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

  return { data };
}
