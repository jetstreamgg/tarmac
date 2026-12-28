import { useMemo } from 'react';
import {
  useHighestRateFromChartData,
  useMultipleRewardsChartInfo,
  useStakeRewardContracts,
  type EarnProductRow
} from '@/hooks';
import { formatDecimalPercentage } from '@/utils';
import { NO_VALUE } from '@/lib/constants';
import { buildEarnWithSkyProducts, type EarnWithSkyProduct } from '../helpers/earnWithSky';
import { useSupplyAccess } from './useSupplyAccess';

const NO_CHARTS: never[] = [];

/**
 * The "Earn with Sky" cards for a set of marketplace rows. Stake has no
 * marketplace row, so its rate is resolved here: the highest stake reward rate,
 * the same source the Stake page and wallet drawer read.
 */
export function useEarnWithSkyProducts(rows: EarnProductRow[]): EarnWithSkyProduct[] {
  const { supplyAccessFor } = useSupplyAccess();

  const { data: stakeRewardContracts, isLoading: contractsLoading } = useStakeRewardContracts();
  const { data: stakeCharts, isLoading: chartsLoading } = useMultipleRewardsChartInfo({
    rewardContractAddresses: stakeRewardContracts?.map(({ contractAddress }) => contractAddress) ?? [],
    kind: 'staking'
  });
  const highestStakeRate = useHighestRateFromChartData(stakeCharts ?? NO_CHARTS);
  const stakeRate = highestStakeRate ? parseFloat(highestStakeRate.rate) : undefined;
  const stakeLoading = contractsLoading || chartsLoading;

  return useMemo(
    () =>
      buildEarnWithSkyProducts(
        rows,
        {
          rate:
            stakeRate !== undefined && !isNaN(stakeRate) && stakeRate > 0
              ? { value: stakeRate, formatted: formatDecimalPercentage(stakeRate) }
              : { formatted: NO_VALUE },
          isLoading: stakeLoading
        },
        supplyAccessFor
      ),
    [rows, stakeRate, stakeLoading, supplyAccessFor]
  );
}
