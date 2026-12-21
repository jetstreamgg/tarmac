import { useCallback } from 'react';
import { useChainId, useConnection } from 'wagmi';
import { formatUnits } from 'viem';
import { TrendingUp } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import {
  getPendleRateBreakdown,
  isMarketMatured,
  TOKENS,
  useNow,
  usePendleClaimableRewards,
  usePendleMarketsApiData,
  usePendleUserPtBalances,
  useTokenBalance,
  type PendleClaimableReward,
  type PendleMarketConfig,
  type PendleRateBreakdown
} from '@/hooks';
import { ClaimOnPendleButton } from './ClaimOnPendleButton';
import { FixedYieldRateBreakdown } from '@/components/product/FixedYieldRateBreakdown';
import { familyMainnetId, formatDecimalPercentage, formatNumber } from '@/utils';
import { Button } from '@/components/ui/button';
import { HeaderBadge } from '@/components/ui/page-header';
import { Pendle } from '@/modules/icons/PendleSymbol';
import { PopoverRateInfo } from '@/modules/ui/components/PopoverRateInfo';
import { RateInfo } from '@/components/product/RateInfo';
import { PositionHero } from '@/components/product/PositionHero';
import { PositionCardError, PositionCardSkeleton } from '@/components/product/PositionCardSkeleton';
import {
  ProductActions,
  ProductFigure,
  ProductPercent,
  ProductPositionCard,
  ProductStat,
  ProductStatPair,
  ProductSupplyCard
} from '@/components/product/ProductCard';
import { InlineTokenLabel } from '@/components/product/InlineTokenLabel';
import { formatIdleBalance, SupplyCardStats } from '@/components/product/SupplyCardStats';
import { AccruedToDateStat } from '@/components/product/AccruedToDateStat';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { earningsForPosition } from '@/modules/portfolio/earnings/earningsForPosition';
import { useWalletEarnings } from '@/modules/portfolio/hooks/useWalletEarnings';

import { Text } from '@/modules/layout/components/Typography';
import { useConnectThenAct } from '@/modules/ui/context/ConnectThenActContext';
import { usePendleModal } from '../hooks/usePendleModal';
import { usePendleRedeemModal } from '../hooks/usePendleRedeemModal';
import { formatMaturity } from '@/modules/earn/helpers/formatMaturity';
import { NO_VALUE } from '@/lib/constants';
import { remainingDaysToMaturity } from '@/modules/earn/helpers/daysToMaturity';
import { FixedYieldTerm } from '@/modules/earn/components/FixedYieldTerm';
import {
  AvailabilityStat,
  FixedYieldWithdrawOnlyNote,
  ViewOnlyAction
} from '@/modules/geo-config/components/ProductRestriction';
import { isSupplyCardViewOnly, type ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';

/**
 * No-position Pendle entry card (Figma 486:33862): "Supply USDS/USDC and earn
 * X% APY" headline, fixed-yield blurb, Current Rate / Idle balance stats and a
 * full-width Supply CTA. No inline input — amount entry happens in the modal.
 */
function PendleSupplyCard({
  market,
  fixedApy,
  rateBreakdown,
  remainingDays,
  viewOnly,
  onSupply
}: {
  market: PendleMarketConfig;
  fixedApy?: number;
  /** Set while a boost campaign runs: the Current Rate stat then shows the net rate (APP-717). */
  rateBreakdown?: PendleRateBreakdown;
  remainingDays: number;
  /** The region can't supply: say so in place of the stats and the CTA. */
  viewOnly: boolean;
  onSupply: () => void;
}) {
  const chainId = useChainId();
  const { address, isConnected } = useConnection();

  // The CTA stays enabled while disconnected: clicking routes through the
  // connect flow and continues into the supply modal once connected.
  const onSupplyOrConnect = useConnectThenAct(onSupply, 'pendle_supply');

  // Pendle markets are mainnet-only; balances follow the fork in dev mode.
  const balanceChainId = familyMainnetId(chainId);

  const { data: balance } = useTokenBalance({
    address,
    chainId: balanceChainId,
    token: TOKENS.usds.address[balanceChainId]
  });

  const rate = fixedApy !== undefined ? formatDecimalPercentage(fixedApy) : NO_VALUE;
  // While a boost runs the headline and the Current Rate stat show the net
  // rate (without "APY": it adds an APR to an APY). The blurb keeps the fixed
  // part alone, since that is the rate held to maturity.
  const currentRate = rateBreakdown ? formatDecimalPercentage(rateBreakdown.netRate) : rate;
  const idleBalance = formatIdleBalance(
    isConnected && balance ? parseFloat(formatUnits(balance.value, 18)) : undefined
  );

  // Built outside <Trans> so each cluster stays a single message placeholder.
  const usdsLabel = <InlineTokenLabel symbol="USDS" />;
  const usdcLabel = <InlineTokenLabel symbol="USDC" />;

  return (
    <ProductSupplyCard
      data-testid="pendle-supply-card"
      badges={
        /* The comp (859:40958) pairs the category badge with the provider one. */
        <div className="flex flex-wrap items-center gap-2">
          <HeaderBadge size="s" className="pl-2">
            <Trans>Fixed yield</Trans>
          </HeaderBadge>
          <HeaderBadge size="s" icon={<Pendle className="size-4" />}>
            <Trans>Powered by Pendle</Trans>
          </HeaderBadge>
        </div>
      }
      title={
        rateBreakdown ? (
          <Trans>
            Supply {usdsLabel} / {usdcLabel} at {currentRate}
          </Trans>
        ) : (
          <Trans>
            Supply {usdsLabel} / {usdcLabel} at {rate} APY
          </Trans>
        )
      }
      description={
        <>
          <Trans>Your rate is fixed when you supply.</Trans>{' '}
          <FixedYieldTerm rate={rate} days={remainingDays} />
        </>
      }
      stats={
        viewOnly ? (
          <AvailabilityStat />
        ) : (
          <SupplyCardStats
            rate={currentRate}
            rateFigure={
              <>
                {/* A boosted rate carries the stars mark and its breakdown in
                    place of the PT mark, like the vault supply card. */}
                {rateBreakdown ? (
                  <FixedYieldRateBreakdown breakdown={rateBreakdown} value={currentRate} align="start" />
                ) : (
                  <>
                    {rate}
                    <TokenIcon
                      token={{ symbol: `PT-${market.underlyingSymbol}` }}
                      width={16}
                      showChainIcon={false}
                      className="h-4 w-4 shrink-0"
                    />
                  </>
                )}
                <PopoverRateInfo type="fixedYield" />
              </>
            }
            idle={idleBalance}
            idleIcon={
              <TokenIcon
                token={{ symbol: 'USDS' }}
                width={16}
                showChainIcon={false}
                className="h-4 w-4 shrink-0"
              />
            }
          />
        )
      }
      cta={
        viewOnly ? (
          <ViewOnlyAction />
        ) : (
          <Button
            variant="primary"
            size="l"
            className="w-full"
            onClick={onSupplyOrConnect}
            data-testid="pendle-supply-cta"
          >
            <Trans>Supply</Trans>
          </Button>
        )
      }
    />
  );
}

/**
 * Position-aware action card for the Pendle product page (ProductDetailTemplate
 * `position` slot, Figma 486:33862 / 486:33998). The user's PT balance picks
 * the card:
 *  - no PT (incl. disconnected) → the no-position "Supply" entry card.
 *  - holds PT → the "My position" summary with Supply / Withdraw buttons that
 *    open the shared modal.
 *
 * Matured markets now reach this card too: holders see the claim layout
 * (`PendleMaturedCard`), which is the detail page's half of the redemption
 * flow the Portfolio and Earn "Requires action" surfaces also open.
 */
/**
 * Matured market with nothing to claim — no wallet connected, or connected and
 * holding none. Both read the same: the market is closed, here is when it
 * matured, and here is somewhere else to go. The disconnected case adds one
 * line, since a zero balance there means unknown rather than empty and every
 * in-app route to this page requires holding matured PT.
 *
 * No comp: the section only draws the matured page for a connected holder
 * (2193:73881); this state could not exist while the route redirected.
 */
function PendleMaturedNoPositionCard({
  maturityLabel,
  isConnected
}: {
  maturityLabel: string;
  isConnected: boolean;
}) {
  return (
    <ProductSupplyCard
      data-testid="pendle-matured-closed-card"
      badges={
        <div className="flex flex-wrap items-center gap-2">
          <HeaderBadge size="s" className="pl-2">
            <Trans>Fixed yield</Trans>
          </HeaderBadge>
          <HeaderBadge size="s" icon={<Pendle className="size-4" />}>
            <Trans>Powered by Pendle</Trans>
          </HeaderBadge>
        </div>
      }
      title={<Trans>This market has matured</Trans>}
      description={
        isConnected ? (
          <Trans>It no longer accepts deposits.</Trans>
        ) : (
          <Trans>It no longer accepts deposits. Connect your wallet to check for a claimable position.</Trans>
        )
      }
      stats={
        // Just the date: the market's rate is no longer on offer, and the
        // API's implied APY after expiry isn't a figure we can label honestly.
        <ProductStatPair>
          <ProductStat size="lg" label={<Trans>Matured</Trans>}>
            <ProductFigure value={maturityLabel}>{maturityLabel}</ProductFigure>
          </ProductStat>
        </ProductStatPair>
      }
    />
  );
}

/**
 * "Claimable rewards" stat for the boost a position has earned (APP-717), as
 * on the Morpho vault card: the amount Pendle has paid out and the wallet has
 * not claimed yet, or a dash while there is none.
 */
function ClaimableRewardsStat({ reward }: { reward?: PendleClaimableReward }) {
  return (
    <ProductStat label={<Trans>Claimable rewards</Trans>}>
      {reward ? (
        <span className="inline-flex items-center gap-1" data-testid="pendle-claimable-rewards">
          {reward.formattedAmount}
          <TokenIcon
            token={{ symbol: reward.tokenSymbol }}
            width={12}
            showChainIcon={false}
            className="h-3 w-3 shrink-0"
          />
        </span>
      ) : (
        <span className="text-fgSecondary">{NO_VALUE}</span>
      )}
    </ProductStat>
  );
}

/**
 * Matured-position card for the detail page. Mirrors the live position card
 * below, so a holder sees the same figures either side of maturity: the PT
 * balance, Accrued to date / You'll claim, Claim date / Fixed rate (now
 * "Ended"), then the ready-to-claim line and a single Claim CTA opening the
 * redeem modal.
 */
function PendleMaturedCard({
  market,
  ptBalance,
  maturityLabel,
  reward
}: {
  market: PendleMarketConfig;
  ptBalance: bigint;
  maturityLabel: string;
  /** Boost rewards still unclaimed on Pendle, if any. */
  reward?: PendleClaimableReward;
}) {
  // Same source as the live card, so the figure carries across maturity.
  // Pendle keeps reporting expired positions; after the claim they move to
  // realised gain.
  const walletEarnings = useWalletEarnings();
  const accrued = earningsForPosition(walletEarnings, `fixed-${market.marketAddress.toLowerCase()}`);
  const positionValue = parseFloat(formatUnits(ptBalance, market.underlyingDecimals));
  // Same figure the live card promises: 1 PT redeems 1 USDS on pegged markets.
  // A non-pegged market redeems through the SY rate, so 1 PT is not 1
  // underlying: give this a real quote before adding one.
  const claimAmount = formatNumber(positionValue, { maxDecimals: 2 });
  const claimSymbol = market.usdsEquivalence === 'pegged' ? 'USDS' : market.underlyingSymbol;

  // Claim stays enabled: off-chain the click switches the wallet first, then
  // opens (usePendleRedeemModal), and the modal explains a quote Pendle can't
  // give. A Safe can't be switched from the dapp, so it disables with the hint
  // instead.
  const { openRedeemModal, isRedeemable, switchBlocked } = usePendleRedeemModal(market);

  return (
    <ProductPositionCard
      data-testid="pendle-matured-position-card"
      hero={
        <PositionHero
          pillSymbol={`PT-${market.underlyingSymbol}`}
          balanceSymbol={`PT-${market.underlyingSymbol}`}
          amount={positionValue}
        />
      }
      stats={
        <>
          <ProductStatPair grow>
            <AccruedToDateStat accrued={accrued} testId="pendle-accrued-to-date" />
            <ProductStat label={<Trans>You&apos;ll claim</Trans>}>
              <TrendingUp className="text-bullish h-3 w-3 shrink-0" />
              {claimAmount}
              <TokenIcon
                token={{ symbol: claimSymbol }}
                width={12}
                showChainIcon={false}
                className="h-3 w-3 shrink-0"
              />
            </ProductStat>
          </ProductStatPair>
          <ProductStatPair grow>
            <ProductStat label={<Trans>Claim date</Trans>}>{maturityLabel}</ProductStat>
            <ProductStat label={<Trans>Fixed rate</Trans>}>
              <Trans>Ended</Trans>
              <RateInfo type="fixedYield" />
            </ProductStat>
          </ProductStatPair>
          {reward && (
            <ProductStatPair grow>
              <ClaimableRewardsStat reward={reward} />
            </ProductStatPair>
          )}
          <Text variant="small" className="text-fgSecondary">
            <Trans>Your position matured on {maturityLabel} and is ready to claim.</Trans>
          </Text>
        </>
      }
      actions={
        <div className="flex flex-col gap-2">
          <ProductActions>
            <Button
              variant="primary"
              size="l"
              onClick={openRedeemModal}
              disabled={switchBlocked || !isRedeemable}
              data-testid="pendle-matured-redeem-button"
            >
              <Trans>Claim</Trans>
            </Button>
          </ProductActions>
          {reward && (
            <ProductActions>
              <ClaimOnPendleButton className="flex-1" testId="pendle-position-claim" />
            </ProductActions>
          )}
          {switchBlocked && (
            <Text variant="small" className="text-fgSecondary" data-testid="pendle-redeem-network-hint">
              <Trans>
                Claiming happens on Ethereum mainnet. Network switching is managed by your Safe app.
              </Trans>
            </Text>
          )}
        </div>
      }
    />
  );
}

/**
 * `access` is what the user's region allows: a restricted one drops Supply from
 * both live cards, and holds the slot until the state is known. Matured markets
 * take no supply from anyone, so their cards read the same everywhere.
 */
export function PendlePositionCard({
  market,
  access
}: {
  market: PendleMarketConfig;
  access: ProductAccess;
}) {
  const { isConnected } = useConnection();

  const { data: ptBalances, unreadMarkets, mutate: mutateBalances } = usePendleUserPtBalances();
  const ptBalance = ptBalances?.[market.marketAddress] ?? 0n;

  const { data: marketsApi } = usePendleMarketsApiData();
  const stats = marketsApi?.[market.marketAddress];

  // Boost rewards Pendle has paid out for this position and the wallet has not
  // claimed. Like the Morpho card, one token is shown.
  const { data: claimableRewards } = usePendleClaimableRewards();
  const reward = claimableRewards?.[market.marketAddress]?.[0];

  const expirySec = stats?.expirySec ?? market.expiry;
  const nowMs = useNow();
  // Set only while a boost campaign runs on the market (APP-717).
  const rateBreakdown = getPendleRateBreakdown(market, stats?.boost, stats?.impliedApy, nowMs);
  const remainingDays = remainingDaysToMaturity(expirySec, nowMs);
  const claimDateLabel = formatMaturity(expirySec);

  const refresh = useCallback(() => {
    mutateBalances();
  }, [mutateBalances]);

  const { openSupply, openWithdraw } = usePendleModal({ onSuccess: refresh });

  // "Accrued to date" is the same per-row slice the Portfolio renders for this
  // market's row (APP-450); react-query shares the underlying fetches.
  const walletEarnings = useWalletEarnings();
  const accrued = earningsForPosition(walletEarnings, `fixed-${market.marketAddress.toLowerCase()}`);

  // A failed read is not an empty position: say so on live and matured markets.
  if (isConnected && unreadMarkets.includes(market.marketAddress)) {
    return <PositionCardError onRetry={refresh} testId="pendle-position-card-error" />;
  }

  // Hold the card slot until the position read resolves — deciding on the 0n
  // fallback flashes the supply pitch at users who hold a position.
  if (access === 'loading' || (isConnected && ptBalances === undefined)) {
    return <PositionCardSkeleton testId="pendle-position-card-skeleton" />;
  }

  // A matured market keeps its detail page (2193:73881): holders get the
  // claim card, everyone else the closed-market state — never the supply
  // pitch, since the market can't accept deposits. Keyed on the registry
  // expiry like the redeem hook; keying on the API stat could render a Claim
  // CTA the hook keeps disabled.
  if (isMarketMatured(market.expiry)) {
    return ptBalance > 0n ? (
      <PendleMaturedCard
        market={market}
        ptBalance={ptBalance}
        maturityLabel={claimDateLabel}
        reward={reward}
      />
    ) : (
      <PendleMaturedNoPositionCard maturityLabel={claimDateLabel} isConnected={isConnected} />
    );
  }

  if (ptBalance === 0n) {
    return (
      <PendleSupplyCard
        market={market}
        fixedApy={stats?.impliedApy}
        rateBreakdown={rateBreakdown}
        remainingDays={remainingDays}
        viewOnly={isSupplyCardViewOnly(access)}
        onSupply={() => openSupply(market)}
      />
    );
  }

  // PT decimals match the underlying's (Pendle convention).
  const positionValue = parseFloat(formatUnits(ptBalance, market.underlyingDecimals));
  // At maturity 1 PT redeems 1 USDS on pegged markets — the claimable amount.
  // The comp (859:41055) tags the figure with a token mark instead of spelling
  // the symbol out, so only the number is formatted here.
  const claimAmount = formatNumber(positionValue, { maxDecimals: 2 });
  const claimSymbol = market.usdsEquivalence === 'pegged' ? 'USDS' : market.underlyingSymbol;

  const fixedRate = stats?.impliedApy !== undefined ? formatDecimalPercentage(stats.impliedApy) : NO_VALUE;
  // The rewards row shows while a boost runs (a dash until the first weekly
  // payout) and for as long as this position has anything left to claim. Not
  // before the rewards read resolves, or after it fails: a dash there would
  // read as "nothing to claim".
  const showRewards = !!reward || (!!rateBreakdown && claimableRewards !== undefined);

  const withdrawOnly = access === 'withdraw-only';
  const supplyButton = !withdrawOnly && (
    <Button
      variant="primary"
      size="l"
      onClick={() => openSupply(market)}
      disabled={!isConnected}
      data-testid="pendle-position-supply"
    >
      <Trans>Supply</Trans>
    </Button>
  );
  const withdrawButton = (
    <Button
      variant={withdrawOnly ? 'primary' : 'secondary'}
      size="l"
      onClick={() => openWithdraw(market)}
      disabled={!isConnected}
      data-testid="pendle-position-withdraw"
    >
      <Trans>Withdraw</Trans>
    </Button>
  );

  return (
    <ProductPositionCard
      data-testid="pendle-position-card"
      hero={
        <PositionHero
          pillSymbol={`PT-${market.underlyingSymbol}`}
          balanceSymbol={`PT-${market.underlyingSymbol}`}
          amount={positionValue}
        />
      }
      stats={
        <>
          <ProductStatPair grow>
            <AccruedToDateStat accrued={accrued} testId="pendle-accrued-to-date" />
            <ProductStat label={<Trans>You&apos;ll claim</Trans>}>
              <TrendingUp className="text-bullish h-3 w-3 shrink-0" />
              {claimAmount}
              <TokenIcon
                token={{ symbol: claimSymbol }}
                width={12}
                showChainIcon={false}
                className="h-3 w-3 shrink-0"
              />
            </ProductStat>
          </ProductStatPair>
          <ProductStatPair grow>
            <ProductStat label={<Trans>Claim date</Trans>}>{claimDateLabel}</ProductStat>
            <ProductStat label={<Trans>Fixed rate</Trans>}>
              <ProductPercent value={fixedRate} />
              <RateInfo type="fixedYield" />
            </ProductStat>
          </ProductStatPair>
          {showRewards && (
            <ProductStatPair grow>
              <ClaimableRewardsStat reward={reward} />
            </ProductStatPair>
          )}
        </>
      }
      actions={
        reward ? (
          /* With rewards to claim, the Morpho card's layout: Supply full width
             over a secondary pair. */
          <div className="flex flex-col gap-2">
            {supplyButton && <ProductActions>{supplyButton}</ProductActions>}
            <ProductActions>
              <ClaimOnPendleButton className="flex-1" testId="pendle-position-claim" />
              {withdrawButton}
            </ProductActions>
          </div>
        ) : (
          <ProductActions>
            {supplyButton}
            {withdrawButton}
          </ProductActions>
        )
      }
      note={withdrawOnly && <FixedYieldWithdrawOnlyNote />}
    />
  );
}
