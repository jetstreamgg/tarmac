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

type RowWithAddress = { address: string };

function groupByAddress<T extends RowWithAddress>(rows: T[]): Map<string, T[]> {
  const byAddress = new Map<string, T[]>();
  for (const row of rows) {
    const address = row.address.toLowerCase();
    byAddress.set(address, [...(byAddress.get(address) ?? []), row]);
  }
  return byAddress;
}

/**
 * Each farm's series, aligned to `addresses`. Rewards farms and staking-engine
 * farms live on separate endpoints, each returning every farm of its kind in
 * one response, so a farm's series is looked up in both. The two are fetched
 * independently: one failing leaves the other's farms intact. A farm on
 * neither endpoint (the deprecated SKY → SPK staking farm) gets an empty series.
 */
export async function fetchRewardsChartInfo(
  addresses: string[],
  daysAgo: number
): Promise<RewardsChartInfoParsed[][]> {
  const [farms, stakingFarms] = await Promise.allSettled([
    fetchFarmsHistoric(farmsHistoricUrl(daysAgo)),
    fetchStakingFarmsHistoric(stakingFarmsHistoricUrl(daysAgo))
  ]);
  if (farms.status === 'rejected') console.warn('Failed to fetch BaLabs farms data', farms.reason);
  if (stakingFarms.status === 'rejected') {
    console.warn('Failed to fetch BaLabs staking farms data', stakingFarms.reason);
  }

  const farmRows = groupByAddress(farms.status === 'fulfilled' ? farms.value : []);
  const stakingRows = groupByAddress(stakingFarms.status === 'fulfilled' ? stakingFarms.value : []);

  return addresses.map(address => {
    const key = address.toLowerCase();
    const rewardsFarm = farmRows.get(key);
    if (rewardsFarm) return transformRewardsChartData(rewardsFarm);
    const stakingFarm = stakingRows.get(key);
    return stakingFarm ? transformStakingFarmChartData(stakingFarm) : [];
  });
}

/**
 * Several farms' daily histories, newest first, aligned to
 * `rewardContractAddresses`. `limit` is the number of daily rows, ending today.
 */
export function useMultipleRewardsChartInfo({
  rewardContractAddresses,
  limit = 100
}: {
  rewardContractAddresses: string[];
  limit?: number;
}): ReadHook & { data?: RewardsChartInfoParsed[][] } {
  const daysAgo = daysAgoForRows(limit);
  const addresses = rewardContractAddresses.map(address => address.toLowerCase());
  const enabled = addresses.length > 0;

  const query = useQuery({
    enabled,
    queryKey: ['reward-charts', daysAgo, addresses],
    queryFn: () => fetchRewardsChartInfo(addresses, daysAgo)
  });

  return toReadHook(
    query,
    enabled
      ? [baLabsDataSource(farmsHistoricUrl(daysAgo)), baLabsDataSource(stakingFarmsHistoricUrl(daysAgo))]
      : []
  );
}
