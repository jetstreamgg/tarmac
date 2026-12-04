import { ReactNode } from 'react';
import { AudioLines } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import type { PendleRateBreakdown } from '@/hooks';
import { formatDecimalPercentage } from '@/utils';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { RateBreakdownMark, RateBreakdownTooltip } from './RateBreakdown';

type FixedYieldRateTooltipProps = {
  breakdown?: PendleRateBreakdown;
  align?: 'start' | 'end';
  className?: string;
  children: ReactNode;
};

type FixedYieldRateBreakdownProps = {
  breakdown?: PendleRateBreakdown;
  value: ReactNode;
  align?: 'start' | 'end';
};

/**
 * Wraps a Fixed Yield net rate in its breakdown tooltip (APP-717): the net
 * rate, then the fixed rate and the boost paid on top of it. Without a
 * breakdown (no active boost) the children render bare, with no tooltip.
 */
export function FixedYieldRateTooltip({ breakdown, align, className, children }: FixedYieldRateTooltipProps) {
  const rewardSymbol = breakdown?.rewardSymbol;
  return (
    <RateBreakdownTooltip
      align={align}
      className={className}
      testId="fixed-yield-rate-breakdown"
      netRate={breakdown && formatDecimalPercentage(breakdown.netRate)}
      rows={
        breakdown && [
          {
            key: 'fixed',
            icon: <AudioLines className="text-fgSecondary size-3 shrink-0" aria-hidden />,
            label: <Trans>Fixed Rate</Trans>,
            value: formatDecimalPercentage(breakdown.fixedApy)
          },
          {
            key: 'boost',
            icon: (
              <TokenIcon
                token={{ symbol: breakdown.rewardSymbol }}
                width={12}
                showChainIcon={false}
                className="size-3 shrink-0"
              />
            ),
            label: <Trans>{rewardSymbol} Boost</Trans>,
            value: `+${formatDecimalPercentage(breakdown.boostApr)}`
          }
        ]
      }
    >
      {children}
    </RateBreakdownTooltip>
  );
}

/**
 * A Fixed Yield rate figure followed by the stars mark, both inside the
 * breakdown tooltip's trigger. Without a breakdown it is the bare figure.
 */
export function FixedYieldRateBreakdown({ breakdown, value, align }: FixedYieldRateBreakdownProps) {
  return (
    <FixedYieldRateTooltip breakdown={breakdown} align={align}>
      {value}
      {breakdown && <RateBreakdownMark />}
    </FixedYieldRateTooltip>
  );
}
