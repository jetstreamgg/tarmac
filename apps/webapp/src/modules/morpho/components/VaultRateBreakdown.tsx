import { ReactNode } from 'react';
import { AudioLines } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import { RateBreakdownMark, RateBreakdownTooltip } from '@/components/product/RateBreakdown';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import type { MorphoVaultRateData } from '@/hooks';

/**
 * Whether there is anything to break a rate down INTO: reward incentives, or a
 * net rate that differs from the native one (a fee). The Risk Capital vaults
 * have neither — net equals native — so their Details row shows the bare
 * figure with no mark and no tooltip (Design QA follow-up, APP-550).
 */
export function hasRateBreakdown(rate?: MorphoVaultRateData): rate is MorphoVaultRateData {
  // The two rates are independently computed API floats: compare at display
  // precision (basis points of a percent), not by the last ulp.
  return !!rate && (rate.rewards.length > 0 || Math.abs(rate.netRate - rate.rate) >= 0.00005);
}

/** The stars mark that tags an incentive-boosted vault rate. */
export const VaultRateMark = RateBreakdownMark;

/**
 * Wraps whatever displays a Morpho net rate in the rate-breakdown tooltip
 * (Figma 1030:60841, APP-443 item 14): the net rate over a hairline, then the
 * native rate and one row per reward incentive. Fees stay out of it — the comp
 * only breaks the rate into what adds up to it.
 *
 * Every surface that shows the net rate on a vault product page wears this —
 * the supply card stat, the chart headline and the Details row — so the mark
 * and its explanation never appear on one and not the others.
 *
 * The tooltip only mounts when there is something to break down (see
 * `hasRateBreakdown`); by default that means an incentive-boosted vault.
 */
export function VaultRateTooltip({
  rate,
  className,
  children
}: {
  rate?: MorphoVaultRateData;
  className?: string;
  children: ReactNode;
}) {
  const boosted = hasRateBreakdown(rate) ? rate : undefined;
  return (
    <RateBreakdownTooltip
      className={className}
      testId="vault-rate-breakdown"
      netRate={boosted?.formattedNetRate}
      rows={
        boosted && [
          {
            key: 'native',
            icon: <AudioLines className="text-fgSecondary size-3 shrink-0" aria-hidden />,
            label: <Trans>Native Rate</Trans>,
            value: boosted.formattedRate
          },
          ...boosted.rewards.map(reward => ({
            key: reward.symbol,
            icon: (
              <TokenIcon
                token={{ symbol: reward.symbol }}
                width={12}
                showChainIcon={false}
                className="size-3 shrink-0"
              />
            ),
            label: <Trans>{reward.symbol} Rewards</Trans>,
            value: reward.formattedApy
          }))
        ]
      }
    >
      {children}
    </RateBreakdownTooltip>
  );
}

/**
 * The Details-row flavour: the figure followed by the mark, both inside the
 * tooltip trigger (Design QA: "this area should be hoverable to see the
 * rewards/rate breakdown + the icon should be placed next to the value, not
 * below"). A vault with nothing to break down — no incentives, net equal to
 * native — shows the bare figure: no mark, no tooltip.
 */
export function VaultRateBreakdown({ rate, value }: { rate?: MorphoVaultRateData; value: string }) {
  return (
    <VaultRateTooltip rate={rate}>
      {value}
      {hasRateBreakdown(rate) && <VaultRateMark />}
    </VaultRateTooltip>
  );
}
