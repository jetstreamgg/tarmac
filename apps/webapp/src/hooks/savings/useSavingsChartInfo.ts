import { useQuery } from '@tanstack/react-query';
import { parseEther } from 'viem';
import { useChainId } from 'wagmi';
import { sUsdsAddress } from './useReadSavingsUsds';
import { baLabsDataSource } from '../constants';
import { ReadHook } from '../hooks';
import { toReadHook } from '../shared/toReadHook';
import { BaLabsSavingsRow, fetchSavingsHistoric, savingsHistoricUrl } from './baLabsSavings';

type SavingsChartInfoParsed = {
  blockTimestamp: number;
  amount: bigint;
};

/**
 * The sUSDS TVL of each day. The series reaches back to 2019 for the DSR, so
 * the days before sUSDS launched (2024-09-17) carry a null total: they are
 * dropped, since a zero would draw years of empty chart.
 */
export function transformSavingsChartData(rows: BaLabsSavingsRow[]): SavingsChartInfoParsed[] {
  return rows.flatMap(({ date, total_susds }) =>
    total_susds === null
      ? []
      : [
          {
            blockTimestamp: new Date(date).getTime() / 1000,
            amount: parseEther(Number(total_susds).toFixed(18)) // no scientific notation
          }
        ]
  );
}

export function useSavingsChartInfo(
  paramChainId?: number,
  options: { limit?: number } = { limit: 100 }
): ReadHook & { data?: SavingsChartInfoParsed[] } {
  // `limit` is the number of days back from today.
  const { limit = 100 } = options;
  const wagmiChainId = useChainId();
  const chainId = paramChainId || wagmiChainId;
  const savingsAddress = sUsdsAddress[chainId as keyof typeof sUsdsAddress];
  const url = savingsAddress ? savingsHistoricUrl(limit) : undefined;

  const query = useQuery({
    enabled: Boolean(url),
    queryKey: ['savings-chart', url?.href],
    queryFn: async () => {
      if (!url) return [];
      try {
        return transformSavingsChartData(await fetchSavingsHistoric(url));
      } catch (error) {
        console.error('Error fetching BaLabs data:', error);
        return [];
      }
    }
  });

  return toReadHook(query, [baLabsDataSource(url)]);
}
