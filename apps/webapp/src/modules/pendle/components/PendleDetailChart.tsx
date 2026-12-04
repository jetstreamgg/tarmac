import { useMemo, useState } from 'react';
import { Trans } from '@lingui/react/macro';
import {
  getPendleRateBreakdown,
  isMarketMatured,
  useNow,
  usePendleMarketChartData,
  usePendleMarketsApiData,
  type PendleMarketConfig
} from '@/hooks';
import { Chart, TimeFrame, type Data } from '@/modules/ui/components/Chart';
import { getDayCountFromTimeFrame } from '@/modules/utils/getDayCountFromTimeFrame';
import { ErrorBoundary } from '@/modules/layout/components/ErrorBoundary';

import { SECONDS_PER_DAY } from '@/utils';
import { FixedYieldRateTooltip } from '@/components/product/FixedYieldRateBreakdown';
import { RateBreakdownMark } from '@/components/product/RateBreakdown';

/**
 * The product-detail Rate chart for a Pendle market — injected into
 * ProductDetailTemplate's `chart` slot, mirroring SavingsDetailChart's
 * composition. The daily series covers the whole market lifetime (markets live
 * for months), so timeframe filtering happens client-side.
 *
 * Once the market matures the series ends at expiry, so the timeframe window
 * is counted back from expiry rather than now. It opens on the whole lifetime
 * and drops the headline: a closed market has no current rate.
 *
 * Rate is the only series: the Liquidity one was pulled in APP-527 because the
 * figure it plotted is AMM liquidity, not the total liquidity the design asks
 * for. `usePendleMarketChartData` still carries the series so it can come back.
 */
export function PendleDetailChart({ market }: { market: PendleMarketConfig }) {
  const matured = isMarketMatured(market.expiry);
  const [timeFrame, setTimeFrame] = useState<TimeFrame>(matured ? 'all' : 'w');

  const { data: points, isLoading, error } = usePendleMarketChartData(market.marketAddress);
  const { data: marketsApi } = usePendleMarketsApiData();
  const stats = marketsApi?.[market.marketAddress];

  // The window's cutoff moves with the clock; the series is daily, so a minute
  // tick is plenty.
  const nowMs = useNow();
  const data = useMemo<Data[]>(() => {
    if (!points) return [];
    const endSec = matured ? market.expiry : Math.floor(nowMs / 1000);
    const cutoffSec = endSec - getDayCountFromTimeFrame(timeFrame) * SECONDS_PER_DAY;
    return (
      points
        // Pendle serves one bucket after expiry with the rate at 0%, which would draw a false cliff.
        .filter(point => point.timestampSec >= cutoffSec && (!matured || point.timestampSec < market.expiry))
        .flatMap(point => {
          // A bucket the API serves without a rate is skipped rather than drawn
          // as a 0% dip.
          if (point.impliedApy === undefined) return [];
          // Percent units (0.045 → 4.5).
          return [{ value: point.impliedApy * 100, date: new Date(point.timestampSec * 1000) }];
        })
    );
  }, [points, timeFrame, nowMs, matured, market.expiry]);

  // While a boost campaign runs, the headline is the net rate (fixed + boost)
  // under a plain "Rate" label, with the stars mark and breakdown tooltip
  // (APP-717). The series below it is still the fixed rate alone — Pendle
  // serves no boost history — so its hover label says so.
  const breakdown = getPendleRateBreakdown(market, stats?.boost, stats?.impliedApy, nowMs);

  // Headline reads the canonical current figure (matching the Details grid),
  // not the last historic bucket.
  const currentRate = breakdown
    ? breakdown.netRate * 100
    : stats?.impliedApy !== undefined
      ? stats.impliedApy * 100
      : undefined;

  return (
    <ErrorBoundary variant="small">
      <Chart
        variant="detail"
        dataTestId="pendle-detail-chart"
        data={data}
        isLoading={isLoading}
        error={error ?? undefined}
        isPercentage
        label={
          matured ? (
            <Trans>Fixed APY history</Trans>
          ) : breakdown ? (
            <Trans>Rate</Trans>
          ) : (
            <Trans>Fixed APY</Trans>
          )
        }
        tooltipLabel={breakdown ? <Trans>Fixed rate</Trans> : <Trans>Rate</Trans>}
        displayValue={currentRate}
        // 16px beside the 44px headline, matching VaultDetailChart.
        valueSuffix={
          breakdown ? (
            // The headline sits at the card's left edge: open the tooltip rightwards.
            <FixedYieldRateTooltip breakdown={breakdown} align="start">
              <RateBreakdownMark className="size-4" />
            </FixedYieldRateTooltip>
          ) : undefined
        }
        hideValue={matured}
        initialTimeFrame={timeFrame}
        onTimeFrameChange={setTimeFrame}
      />
    </ErrorBoundary>
  );
}
