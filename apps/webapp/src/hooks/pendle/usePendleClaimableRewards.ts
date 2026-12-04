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
 * The claim happens in another tab, so the read refetches every time this one
 * regains focus: a wallet that has just claimed on Pendle should come back to
 * an updated amount. Pendle's own indexing can still lag the claim by a while.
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
    staleTime: 60_000,
    refetchOnWindowFocus: 'always'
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
