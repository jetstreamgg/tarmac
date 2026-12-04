import { useQuery } from '@tanstack/react-query';
import { mainnet } from 'wagmi/chains';
import { pendleDataSource } from '../constants';
import { PENDLE_MARKETS } from './constants';
import { PendleMarketsStats, PendleMarketsStatsHook } from './pendle';
import { fetchPendleMarketsByIds, fetchPendlePortalCampaigns } from './pendleApiClient';
import { parsePendleBoost } from './helpers';
import { formatWholeUsd } from '@/utils';

/**
 * Hook for fetching headline stats (implied APY, TVL) for every market in
 * PENDLE_MARKETS in a single API call, plus any PT buyer boost campaign Pendle
 * lists for them (a second call, in parallel).
 *
 * The result is keyed by `marketAddress` exactly as it appears in
 * PENDLE_MARKETS, so consumers can do `marketsApi?.[market.marketAddress]`
 * for either an overview list (iterate PENDLE_MARKETS) or a detail view
 * (look up the active market). One cache entry serves both.
 *
 * Our integration only adds mainnet markets to PENDLE_MARKETS, and Pendle's
 * API doesn't serve Tenderly, so we always query mainnet regardless of the
 * connected chain.
 */
export function usePendleMarketsApiData(): PendleMarketsStatsHook {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['pendle-markets-api'],
    queryFn: async (): Promise<PendleMarketsStats> => {
      const [results, campaigns] = await Promise.all([
        fetchPendleMarketsByIds(
          mainnet.id,
          PENDLE_MARKETS.map(m => m.marketAddress)
        ),
        // The boost is an extra on top of the stats: if its endpoint fails the
        // markets still load, just without a boost (APP-717).
        fetchPendlePortalCampaigns(mainnet.id).catch(() => [])
      ]);

      // ISO timestamp ("2026-05-28T00:00:00.000Z") → unix seconds; undefined if missing/unparseable.
      const parseIsoToSec = (iso?: string): number | undefined => {
        if (!iso) return undefined;
        const ms = Date.parse(iso);
        return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
      };

      const map: PendleMarketsStats = {} as PendleMarketsStats;
      PENDLE_MARKETS.forEach(market => {
        const summary = results.find(r => r.address.toLowerCase() === market.marketAddress.toLowerCase());
        if (!summary) return;
        const tvl = summary.details.totalTvl;
        map[market.marketAddress] = {
          impliedApy: summary.details.impliedApy ?? 0,
          underlyingApy: summary.details.underlyingApy,
          liquidity: summary.details.liquidity,
          tvl,
          formattedTvl: tvl !== undefined ? formatWholeUsd(tvl) : undefined,
          expirySec: parseIsoToSec(summary.expiry),
          startTimestampSec: parseIsoToSec(summary.timestamp),
          boost: parsePendleBoost(campaigns, market.marketAddress)
        };
      });
      return map;
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false
  });

  return {
    isLoading,
    data,
    error,
    mutate: refetch,
    dataSources: [pendleDataSource()]
  };
}
