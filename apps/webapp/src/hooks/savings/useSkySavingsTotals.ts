import { useQuery } from '@tanstack/react-query';
import { baLabsDataSource } from '../constants';
import { ReadHook } from '../hooks';
import { toReadHook } from '../shared/toReadHook';
import { fetchSavingsTotals, savingsTotalsUrl } from './baLabsSavings';

type SkySavingsTotals = {
  /** sUSDS TVL in USDS, as a decimal string; excludes the legacy DSR. */
  totalSusds: string;
};

/**
 * Today's sUSDS TVL from BA Labs: the value the Savings TVL chart ends on, so
 * a figure shown next to that chart reads this rather than `useOverallSkyData`.
 */
export function useSkySavingsTotals(): ReadHook & { data?: SkySavingsTotals } {
  const url = savingsTotalsUrl();

  const query = useQuery({
    queryKey: ['sky-savings-totals', url.href],
    queryFn: async (): Promise<SkySavingsTotals> => {
      const { total_susds } = await fetchSavingsTotals(url);
      return { totalSusds: total_susds ?? '' };
    }
  });

  return toReadHook(query, [baLabsDataSource(url)]);
}
