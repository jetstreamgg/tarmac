import { useQuery } from '@tanstack/react-query';
import { baLabsDataSource } from '../constants';
import { ReadHook } from '../hooks';
import { toReadHook } from '../shared/toReadHook';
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
}): ReadHook & { data?: RewardsChartInfoParsed[] } {
  const url = rewardContractAddress
    ? farmHistoricUrl(rewardContractAddress, daysAgoForRows(limit))
    : undefined;

  const query = useQuery({
    enabled: Boolean(url),
    queryKey: ['reward-chart', url?.href],
    queryFn: async () => {
      if (!url) return [];
      try {
        return transformRewardsChartData(await fetchFarmsHistoric(url));
      } catch (error) {
        console.error('Error fetching BaLabs data:', error);
        return [];
      }
    }
  });

  return toReadHook(query, [baLabsDataSource(url)]);
}
