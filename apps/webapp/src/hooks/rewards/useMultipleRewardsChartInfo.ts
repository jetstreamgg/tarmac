import { useQuery } from '@tanstack/react-query';
import { baLabsDataSource } from '../constants';
import { ReadHook } from '../hooks';
import { toReadHook } from '../shared/toReadHook';
import {
  daysAgoForRows,
  farmsHistoricUrl,
  fetchFarmsHistoric,
  fetchStakingFarmsHistoric,
  stakingFarmsHistoricUrl
} from './baLabsFarms';
import {
  RewardsChartInfoParsed,
  transformRewardsChartData,
  transformStakingFarmChartData
} from './useRewardsChartInfo';

/**
 * Which endpoint a farm lives on: `rewards` for the token-rewards farms,
 * `staking` for the staking engine's. No farm is on both.
 */
export type FarmKind = 'rewards' | 'staking';

/** Every farm's series of one kind, by lowercase address. */
type SeriesByFarm = Record<string, RewardsChartInfoParsed[]>;

const FARMS_STALE_TIME_MS = 5 * 60_000;

function seriesByFarm<T extends { address: string }>(
  rows: T[],
  transform: (rows: T[]) => RewardsChartInfoParsed[]
): SeriesByFarm {
  const rowsByFarm: Record<string, T[]> = {};
  for (const row of rows) (rowsByFarm[row.address.toLowerCase()] ??= []).push(row);
  return Object.fromEntries(Object.entries(rowsByFarm).map(([farm, own]) => [farm, transform(own)]));
}

const historicUrl = (kind: FarmKind, daysAgo: number): URL =>
  kind === 'staking' ? stakingFarmsHistoricUrl(daysAgo) : farmsHistoricUrl(daysAgo);

/** Every farm of one kind in a single request; rejects when the endpoint fails. */
export async function fetchSeriesByFarm(kind: FarmKind, daysAgo: number): Promise<SeriesByFarm> {
  const url = historicUrl(kind, daysAgo);
  return kind === 'staking'
    ? seriesByFarm(await fetchStakingFarmsHistoric(url), transformStakingFarmChartData)
    : seriesByFarm(await fetchFarmsHistoric(url), transformRewardsChartData);
}

/**
 * Several farms' daily histories, newest first, aligned to
 * `rewardContractAddresses`. `limit` is the number of daily rows, ending today.
 *
 * The endpoint answers with every farm of its kind, so the cache entry holds
 * them all and each caller selects its own: callers asking for different farms
 * over the same range share one request. A farm the endpoint does not list
 * (the deprecated SKY → SPK staking farm) gets an empty series.
 */
export function useMultipleRewardsChartInfo({
  rewardContractAddresses,
  kind,
  limit = 100
}: {
  rewardContractAddresses: string[];
  kind: FarmKind;
  limit?: number;
}): ReadHook & { data?: RewardsChartInfoParsed[][] } {
  const daysAgo = daysAgoForRows(limit);
  const enabled = rewardContractAddresses.length > 0;

  const { data, error, isLoading, isLoadingError, refetch } = useQuery({
    enabled,
    queryKey: ['reward-charts', kind, daysAgo],
    queryFn: () => fetchSeriesByFarm(kind, daysAgo),
    select: series => rewardContractAddresses.map(address => series[address.toLowerCase()] ?? []),
    // Daily rows: a surface opened next to another reuses its series.
    staleTime: FARMS_STALE_TIME_MS
  });

  return toReadHook(
    {
      // The entry is shared, so a caller with no farms can find it filled.
      data: enabled ? data : undefined,
      // A failed background refetch keeps the series already on screen.
      error: enabled && isLoadingError ? error : null,
      isLoading,
      refetch
    },
    enabled ? [baLabsDataSource(historicUrl(kind, daysAgo))] : []
  );
}
