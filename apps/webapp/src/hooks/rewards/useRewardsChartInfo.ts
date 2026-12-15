import { useQuery } from '@tanstack/react-query';
import { baLabsDataSource } from '../constants';
import { toReadHook } from '../shared/toReadHook';
import type { BaLabsHistoricHook } from '../shared/useBaLabsHistoric';
import {
  BaLabsFarmRow,
  BaLabsStakingFarmRow,
  daysAgoForRows,
  farmHistoricUrl,
  fetchFarmsHistoric
} from './baLabsFarms';

export type RewardsChartInfoParsed = {
  blockTimestamp: number;
  /** Decimal fraction (0.0508 = 5.08%); `'0'` on a farm with no rate. */
  rate: string;
  totalSupplied: string;
  /** Rewards farms only: staking-engine farm rows carry no supplier count. */
  suppliers?: number;
  /** Rewards farms only: cumulative rewards paid out. */
  totalRewarded?: string;
};

const toTimestamp = (date: string) => new Date(date).getTime() / 1000;

// The endpoints return oldest first; every consumer reads the series newest
// first (`series[0]` is today), the order the old paginated API returned.
const newestFirst = <T extends { date: string }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

/** A rewards farm's rows as chart points, newest first. */
export function transformRewardsChartData(rows: BaLabsFarmRow[]): RewardsChartInfoParsed[] {
  return newestFirst(rows).map(row => ({
    blockTimestamp: toTimestamp(row.date),
    rate: row.rate ?? '0',
    totalSupplied: row.total_supply,
    suppliers: row.unique_suppliers,
    totalRewarded: row.total_farmed
  }));
}

/** A staking-engine farm's rows as chart points, newest first. */
export function transformStakingFarmChartData(rows: BaLabsStakingFarmRow[]): RewardsChartInfoParsed[] {
  return newestFirst(rows).map(row => ({
    blockTimestamp: toTimestamp(row.date),
    rate: row.rate ?? '0',
    totalSupplied: row.total_staking
  }));
}

/**
 * One rewards farm's daily history, newest first. `limit` is the number of
 * daily rows, ending today.
 */
export function useRewardsChartInfo({
  rewardContractAddress,
  limit = 100
}: {
  rewardContractAddress: string;
  limit?: number;
}): BaLabsHistoricHook<RewardsChartInfoParsed> {
  const farm = rewardContractAddress.toLowerCase();
  const daysAgo = daysAgoForRows(limit);
  const url = farm ? farmHistoricUrl(farm, daysAgo) : undefined;

  const { data, error, isLoading, isLoadingError, isPlaceholderData, refetch } = useQuery({
    enabled: Boolean(url),
    queryKey: ['reward-chart', farm, daysAgo],
    queryFn: async () => (url ? transformRewardsChartData(await fetchFarmsHistoric(url)) : []),
    // A timeframe switch only changes `daysAgo`: keep the series on screen while
    // the new range loads (APP-407), but never carry one farm's over to another.
    placeholderData: (previousData, previousQuery) =>
      farm && previousQuery?.queryKey[1] === farm ? previousData : undefined
  });

  return {
    // A failed background refetch keeps the series already on screen.
    ...toReadHook({ data, error: isLoadingError ? error : null, isLoading, refetch }, [
      baLabsDataSource(url)
    ]),
    isPlaceholderData
  };
}
