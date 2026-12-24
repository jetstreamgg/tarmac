import { ReactNode, useState } from 'react';
import { Trans } from '@lingui/react/macro';
import { cn } from '@/lib/cn';
import { BP, useBreakpointIndex, type EarnProductRow } from '@/hooks';
import { formatDecimalPercentage, getChainIcon } from '@/utils';
import { Button } from '@/components/ui/button';
import { HeaderBadge } from '@/components/ui/page-header';
import { IconboxStatus } from '@/components/ui/iconbox';
import { RiskTierDetailsTrigger } from '@/components/product/RiskTierDetails';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { IconStack } from '@/modules/ui/components/TokenIconStack';
import { Pendle } from '@/modules/icons/PendleSymbol';
import { Skeleton } from '@/components/ui/skeleton';
import { formatMaturity } from '../helpers/formatMaturity';
import { formatUsdCompact } from '../helpers/formatUsdCompact';
import { NO_VALUE } from '@/lib/constants';
import { remainingDaysToMaturity } from '../helpers/daysToMaturity';
import { FixedYieldTerm } from './FixedYieldTerm';
import { rateInfoFor, RateInfo } from '@/components/product/RateInfo';
import { FixedYieldRateBreakdown } from '@/components/product/FixedYieldRateBreakdown';

/** The row's rate, or an inline skeleton while its source is still loading. */
function RateFigure({ row, className = 'h-4 w-12' }: { row: EarnProductRow; className?: string }) {
  if (row.rate.value === undefined && row.isLoading) {
    return <Skeleton className={cn('inline-block rounded align-baseline', className)} />;
  }
  return <>{row.rate.formatted}</>;
}

/** Render-time context handed to the content hooks of a descriptor. */
type HighlightedProductContext = {
  /** Mount-time clock (kept out of render for react-hooks/purity). */
  now: number;
};

/**
 * Editorial descriptor for one highlighted product: which marketplace row
 * feeds it, whether product wants it shown, and the card content as render
 * hooks over that row. Layout stays with the component — one visible product
 * renders the full-width desktop treatment when `wide` is provided, any other
 * combination the vertical cards.
 */
export type HighlightedProduct = {
  /** Stable key; also the testid suffix (`earn-featured-{id}`). */
  id: string;
  /** The product switch: flip to feature/unfeature without touching markup. */
  visible: boolean;
  findRow: (rows: EarnProductRow[]) => EarnProductRow | undefined;
  badges: (row: EarnProductRow) => ReactNode;
  icon: (row: EarnProductRow) => ReactNode;
  title: (row: EarnProductRow) => ReactNode;
  description: (row: EarnProductRow, context: HighlightedProductContext) => ReactNode;
  stats: (row: EarnProductRow) => ReactNode;
  /** Distinct full-width desktop card (1036:201301), used when this is the only visible product. */
  wide?: (row: EarnProductRow, onOpen: () => void, ctaLabel: ReactNode) => ReactNode;
};

/** Badges / Set: the bordered pill around the overlapping network icons (S 16px / M 24px). */
function NetworksBadge({ networks, size = 's' }: { networks: number[]; size?: 's' | 'm' }) {
  return (
    <span
      className={cn(
        'border-glassBorder flex w-fit items-center rounded-full border p-1',
        size === 'm' ? 'h-8' : 'h-6'
      )}
    >
      <IconStack size={size === 'm' ? 24 : 16}>
        {networks.map(id => getChainIcon(id, 'h-full w-full'))}
      </IconStack>
    </span>
  );
}

function Stat({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    // The label never wraps, so the stat's minimum width is the wider of the
    // label and the value's longest unbreakable run; the value may wrap onto
    // a second line when the row gets tight (see the stats row in
    // FeaturedCard), so the slot has a minimum height, not a fixed one.
    <div className="flex flex-col gap-1">
      <span className="text-fgSecondary text-xs leading-[18px] whitespace-nowrap">{label}</span>
      {/* The value slot is at least its own line height and centres what it
          holds, rather than letting the content sit on the text baseline: the
          risk pill is a 15px box with no text in it, so baseline alignment
          hangs it ~3.5px below the neighbouring figures. */}
      <span className="text-fgPrimary font-circle flex min-h-[18px] items-center text-base leading-[18px] font-medium tracking-[-0.32px] md:min-h-[22px] md:text-lg md:leading-[22px] md:tracking-[-0.36px]">
        {children}
      </span>
    </div>
  );
}

/**
 * Hairline between stats, owning the space on either side of it. The comp
 * puts 24px each side (a 49px slot); the slot is a flexible spacer that
 * grows to that and shrinks to 8px each side (17px) when the stats row gets
 * tight, so the spacing gives before any value wraps (see the stats row in
 * FeaturedCard). The stats themselves don't grow, so only the spacers take up
 * slack.
 */
function StatDivider() {
  return (
    <div className="flex max-w-[49px] min-w-[17px] flex-1 basis-[17px] justify-center self-center">
      <div className="bg-borderPrimary h-6 w-px" />
    </div>
  );
}

/**
 * Rate stat label: the mobile comp says "APY" (486:22051), the desktop comps
 * "Rate" (1036:201228). A boosted Fixed Yield rate is "Rate" on both: the net
 * figure adds a boost APR to the fixed APY, so it is not an APY (APP-717).
 */
function RateLabel({ boosted = false }: { boosted?: boolean }) {
  if (boosted) return <Trans>Rate</Trans>;
  return (
    <>
      <span className="md:hidden">
        <Trans>APY</Trans>
      </span>
      <span className="hidden md:inline">
        <Trans>Rate</Trans>
      </span>
    </>
  );
}

/**
 * The one-card desktop treatment for Sky Savings (1036:201306, 1032×320): 3D
 * coin bleeding off the clipped left edge, badges / headline+blurb / stats
 * spread over the card height, Earn CTA bottom-right. The coin asset is the
 * in-card render chroma-masked to transparency — swap for a source export if
 * design provides the library asset.
 */
function SavingsCardWide({
  row,
  onOpen,
  ctaLabel
}: {
  row: EarnProductRow;
  onOpen: () => void;
  ctaLabel: ReactNode;
}) {
  return (
    <article
      className="bg-bgSecondary relative hidden min-h-80 flex-col justify-between overflow-hidden rounded-[28px] py-10 pr-10 pl-60 backdrop-blur-[20px] md:flex"
      data-testid="earn-featured-savings-wide"
    >
      <img
        src="/illustrations/illustration-supply-coins.png"
        alt=""
        className="absolute top-1/2 left-0 h-[254px] w-auto -translate-y-1/2"
      />
      <div className="flex flex-wrap items-center gap-2">
        <HeaderBadge
          icon={
            <TokenIcon token={{ symbol: 'sUSDS' }} width={16} showChainIcon={false} className="h-4 w-4" />
          }
        >
          <Trans>Savings</Trans>
        </HeaderBadge>
        <HeaderBadge
          icon={<TokenIcon token={{ symbol: 'SKY' }} width={16} showChainIcon={false} className="h-4 w-4" />}
        >
          <Trans>Powered by Sky</Trans>
        </HeaderBadge>
        <NetworksBadge networks={row.networks} size="m" />
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-fgPrimary font-circle max-w-[671px] text-[32px] leading-[35px] font-medium tracking-[-0.64px]">
          {/* While the rate loads the figure wears the pulsing-pill dress (class
              changes keep the extracted message identical). */}
          <Trans>
            Supply {row.supplyTokens.join('/')} at{' '}
            <span
              className={cn(
                'bg-linear-to-b from-[#949aff] to-[#504dff] bg-clip-text text-transparent',
                row.rate.value === undefined &&
                  row.isLoading &&
                  'bg-surface animate-pulse rounded-lg bg-none bg-clip-border select-none'
              )}
            >
              {row.rate.formatted}
            </span>{' '}
            APY
          </Trans>
        </h3>
        <p className="text-fgSecondary max-w-[479px] text-xs leading-[18px]">
          <Trans>
            sUSDS gives you simple access to the Sky Savings Rate, with instant liquidity and zero fees. The
            rate is variable, funded from Sky&apos;s protocol surplus.
          </Trans>
        </p>
      </div>
      <div className="flex items-end justify-between">
        <div className="flex items-center gap-8">
          <div className="flex flex-col gap-1">
            <span className="text-fgSecondary text-xs leading-[18px]">
              <Trans>TVL</Trans>
            </span>
            <span className="text-fgPrimary font-circle text-lg leading-[22px] font-medium tracking-[-0.36px]">
              {row.tvl ? (
                formatUsdCompact(row.tvl.totalUsd)
              ) : row.isLoading ? (
                <Skeleton className="h-5 w-16 rounded" />
              ) : (
                NO_VALUE
              )}
            </span>
          </div>
          <div className="bg-borderPrimary h-8 w-px shrink-0" />
          <div className="flex flex-col gap-1">
            <span className="text-fgSecondary text-xs leading-[18px]">
              <Trans>Risk</Trans>
            </span>
            {/* Same centred value slot as `Stat` — it lines the pill up with
                the TVL figure beside it instead of nudging it with the gap. */}
            <span className="flex h-[22px] items-center">
              <RiskTierDetailsTrigger profile={row.riskProfile} />
            </span>
          </div>
        </div>
        <Button variant="primary" size="l" className="w-28" onClick={onOpen}>
          {ctaLabel}
        </Button>
      </div>
    </article>
  );
}

/**
 * The data source for the /earn hero band (APP-395): one descriptor per
 * highlightable product. Which products show — and therefore whether the band
 * renders one card (full-width on desktop) or two (stacked / side-by-side) —
 * is just the `visible` flags; adding a product is a new entry, not new
 * markup. Live numbers always come from the matched marketplace row.
 */
export const HIGHLIGHTED_PRODUCTS: HighlightedProduct[] = [
  {
    id: 'savings',
    visible: true,
    findRow: rows => rows.find(row => row.id === 'savings'),
    badges: row => (
      <>
        <HeaderBadge
          size="s"
          icon={<TokenIcon token={{ symbol: 'SKY' }} width={16} showChainIcon={false} className="h-4 w-4" />}
        >
          <Trans>Powered by Sky</Trans>
        </HeaderBadge>
        <NetworksBadge networks={row.networks} />
      </>
    ),
    icon: row => (
      <IconboxStatus size="l" className="size-14 md:size-16">
        <TokenIcon token={{ symbol: row.tokenSymbol }} width={52} showChainIcon={false} />
      </IconboxStatus>
    ),
    title: () => <Trans>Sky Savings</Trans>,
    description: () => (
      <Trans>
        sUSDS gives you simple access to the Sky Savings Rate, with instant liquidity and zero fees. The rate
        is variable, funded from Sky&apos;s protocol surplus.
      </Trans>
    ),
    stats: row => (
      <>
        <Stat label={<RateLabel />}>
          <span className="flex items-center gap-1.5">
            <RateFigure row={row} />
            <RateInfo type={rateInfoFor(row)} />
          </span>
        </Stat>
        <StatDivider />
        <Stat label={<Trans>Risk</Trans>}>
          <RiskTierDetailsTrigger profile={row.riskProfile} />
        </Stat>
      </>
    ),
    wide: (row, onOpen, ctaLabel) => <SavingsCardWide row={row} onOpen={onOpen} ctaLabel={ctaLabel} />
  },
  {
    id: 'fixed',
    visible: true,
    findRow: rows => rows.find(row => row.kind === 'fixed'),
    badges: row => (
      <>
        <HeaderBadge size="s" className="md:text-fgSecondary px-2">
          <Trans>Fixed yield</Trans>
        </HeaderBadge>
        <HeaderBadge size="s" icon={<Pendle className="h-4 w-4" />}>
          <Trans>Powered by Pendle</Trans>
        </HeaderBadge>
        <NetworksBadge networks={row.networks} />
      </>
    ),
    icon: row => (
      <IconboxStatus size="l" type="success" className="size-14 md:size-16">
        <TokenIcon token={{ symbol: row.tokenSymbol }} width={52} showChainIcon={false} />
      </IconboxStatus>
    ),
    title: row => row.name,
    description: (row, { now }) => {
      const days = row.maturity ? remainingDaysToMaturity(row.maturity, now) : undefined;
      return (
        <>
          <Trans>Your rate is fixed when you supply.</Trans>{' '}
          {/* The sentence promises a rate fixed to maturity, so it quotes the
              fixed part alone even while a boost lifts the Rate stat. */}
          <FixedYieldTerm
            rate={
              row.rateBreakdown ? formatDecimalPercentage(row.rateBreakdown.fixedApy) : row.rate.formatted
            }
            days={days}
          />
        </>
      );
    },
    stats: row => (
      <>
        <Stat label={<RateLabel boosted={!!row.rateBreakdown} />}>
          <span className="flex items-center gap-1.5">
            {/* The stat sits at the card's left edge: open the tooltip rightwards. */}
            <FixedYieldRateBreakdown
              breakdown={row.rateBreakdown}
              value={<RateFigure row={row} />}
              align="start"
            />
            <RateInfo type={rateInfoFor(row)} />
          </span>
        </Stat>
        <StatDivider />
        {row.maturity && (
          <>
            {/* Day and month are glued so a tight row breaks the date into at
                most two lines ("26 Nov" / "2026"), never three. */}
            <Stat label={<Trans>Maturity date</Trans>}>
              {formatMaturity(row.maturity).replace(' ', '\u00a0')}
            </Stat>
            <StatDivider />
          </>
        )}
        <Stat label={<Trans>Risk</Trans>}>
          <RiskTierDetailsTrigger profile={row.riskProfile} />
        </Stat>
      </>
    )
  }
];

/**
 * The vertical card anatomy — stacked on mobile (486:22051), side-by-side
 * two-up on desktop (1036:201228: 32px padding, 64px icon left of the badges,
 * Heading 5 title, Label 3 stat values, inline 112×48 Earn CTA).
 */
function FeaturedCard({
  product,
  row,
  context,
  ctaLabel,
  onOpen
}: {
  product: HighlightedProduct;
  row: EarnProductRow;
  context: HighlightedProductContext;
  ctaLabel: ReactNode;
  onOpen: () => void;
}) {
  return (
    <article
      className="bg-bgSecondary flex flex-col rounded-[28px] p-5 backdrop-blur-[20px] md:p-8"
      data-testid={`earn-featured-${product.id}`}
    >
      <div className="flex flex-col md:flex-row-reverse md:items-start md:justify-between">
        <div className="flex flex-wrap items-center gap-2">{product.badges(row)}</div>
        <div className="mt-6 md:mt-0">{product.icon(row)}</div>
      </div>
      <h3 className="text-fgPrimary font-circle mt-5 text-xl leading-[22px] font-medium tracking-[-0.4px] md:mt-10 md:text-2xl md:leading-[26px] md:tracking-[-0.48px]">
        {product.title(row)}
      </h3>
      <p className="text-fgSecondary mt-2 text-xs leading-[18px] md:max-w-[370px]">
        {product.description(row, context)}
      </p>
      {/* Stats + CTA stay on one line for as long as possible (APP-549, the
          two-up grid beside a wallet extension panel). The stats group is
          `flex-1` from a zero basis with min-width:auto, so the row's wrap
          decision is made against the group's *min-content* width: as the
          card narrows the group gives up slack in order — first the spacing
          around the dividers (24px → 8px, see StatDivider), then the maturity
          date drops to two lines — and only once even that can't sit beside
          the CTA does the CTA wrap onto its own line, right-aligned. Stats align at the top
          so their labels stay on one line while a two-line value hangs below.
          The row aligns at the bottom so the stats sit on the CTA's baseline
          when the CTA is the taller item (the one-line case); the CTA centres
          itself so that when a two-line value makes the stats taller, it sits
          mid-row instead of hanging off the last line. */}
      <div className="mt-8 flex flex-1 flex-wrap items-end gap-6 md:mt-10">
        <div className="flex flex-1 items-start">{product.stats(row)}</div>
        <Button
          variant="primary"
          size="l"
          className="ml-auto hidden w-28 shrink-0 self-center md:inline-flex"
          onClick={onOpen}
        >
          {ctaLabel}
        </Button>
      </div>
      <Button variant="primary" size="m" className="mt-5 w-full md:hidden" onClick={onOpen}>
        {ctaLabel}
      </Button>
    </article>
  );
}

/**
 * The highlighted product cards of the /earn hero band, driven by the
 * `HIGHLIGHTED_PRODUCTS` descriptors (overridable per render for
 * tests/previews). One visible product with a `wide` treatment renders it
 * full-width on desktop; anything else renders the vertical cards — stacked
 * below lg, a two-up grid from lg (912, the shell's tablet seam, APP-549: a
 * two-up card at the md tier was too narrow for the stat row).
 */
export function EarnFeaturedCards({
  rows,
  onSelect,
  isSupplyRestricted,
  products = HIGHLIGHTED_PRODUCTS
}: {
  rows: EarnProductRow[];
  onSelect: (id: string) => void;
  /** Whether the region can't supply to the row's product; its card then says "View". */
  isSupplyRestricted: (row: EarnProductRow) => boolean;
  products?: HighlightedProduct[];
}) {
  const { bpi } = useBreakpointIndex();
  const isMobile = bpi < BP.md;
  // Mount-time clock for the maturity countdown — day granularity, so a stale
  // "now" within a session is fine, and the initializer keeps render pure.
  const [now] = useState(() => Date.now());
  const context: HighlightedProductContext = { now };
  const ctaLabelFor = (row: EarnProductRow) =>
    isSupplyRestricted(row) ? <Trans>View</Trans> : <Trans>Supply</Trans>;

  const visible = products
    .filter(product => product.visible)
    .map(product => ({ product, row: product.findRow(rows) }))
    .filter((entry): entry is { product: HighlightedProduct; row: EarnProductRow } => !!entry.row);

  if (visible.length === 0) return null;

  const [first] = visible;
  if (visible.length === 1 && !isMobile && first.product.wide) {
    return (
      <div className="flex flex-col" data-testid="earn-featured-cards">
        {first.product.wide(first.row, () => onSelect(first.row.id), ctaLabelFor(first.row))}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex flex-col gap-3',
        visible.length > 1 && 'lg:grid lg:grid-cols-2 lg:items-stretch lg:gap-4'
      )}
      data-testid="earn-featured-cards"
    >
      {visible.map(({ product, row }) => (
        <FeaturedCard
          key={product.id}
          product={product}
          row={row}
          context={context}
          ctaLabel={ctaLabelFor(row)}
          onOpen={() => onSelect(row.id)}
        />
      ))}
    </div>
  );
}
