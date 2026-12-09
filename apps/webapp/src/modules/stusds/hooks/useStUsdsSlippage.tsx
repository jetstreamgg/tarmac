import { useMemo, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { STUSDS_PROVIDER_CONFIG } from '@/hooks';
import { formatNumber } from '@/utils';
import { SlippageMenu } from '@/components/ui/SlippageMenu';

const BPS = 10_000;
const DEFAULT_SLIPPAGE = STUSDS_PROVIDER_CONFIG.defaultSlippageBps / BPS;
/** Upper bound of the custom input, in percent. */
const MAX_SLIPPAGE_PERCENT = 5;

/** What the modal grids draw for the slippage tolerance of a Curve route. */
export type StUsdsSlippageCell = {
  /** Formatted tolerance (e.g. "0.05%"). */
  value: string;
  /** "Auto" at the default, "Custom" otherwise. */
  mode: string;
  /** Inline gear opening the slippage menu. */
  action: ReactNode;
};

/**
 * Slippage tolerance for the stUSDS Curve route (APP-719): the default from the
 * provider config, changeable through the shared slippage menu. Held for the
 * life of the modal only, so a widened tolerance never carries over to a later
 * transaction unnoticed.
 */
export function useStUsdsSlippage(): { slippageBps: number; slippageCell: StUsdsSlippageCell } {
  const [slippage, setSlippage] = useState(DEFAULT_SLIPPAGE);
  // The menu reports 0 while its custom input is empty: the swap keeps the default
  // rather than a zero tolerance, which any pool movement would revert.
  const slippageBps = slippage > 0 ? Math.round(slippage * BPS) : STUSDS_PROVIDER_CONFIG.defaultSlippageBps;

  // Stable between changes, so the form's review memo can depend on the cell itself.
  const slippageCell = useMemo<StUsdsSlippageCell>(
    () => ({
      value: `${formatNumber(slippageBps / 100, { maxDecimals: 2 })}%`,
      mode: slippageBps === STUSDS_PROVIDER_CONFIG.defaultSlippageBps ? t`Auto` : t`Custom`,
      action: (
        <SlippageMenu
          value={slippage}
          defaultValue={DEFAULT_SLIPPAGE}
          onChange={setSlippage}
          max={MAX_SLIPPAGE_PERCENT}
          // The grid's inline gear, as the Pendle modals draw it.
          triggerClassName="text-fgSecondary hover:text-fgPrimary data-[state=open]:text-fgPrimary p-0 [&>svg]:size-3"
          dataTestId="stusds-slippage-menu"
        />
      )
    }),
    [slippage, slippageBps]
  );

  return { slippageBps, slippageCell };
}
