import { useEffect, useState } from 'react';
import { useConnection, useEnsName } from 'wagmi';
import { useNavigate } from '@tanstack/react-router';
import { mainnet } from 'viem/chains';
import { Trans } from '@lingui/react/macro';
import { useEarnMarketplace, useOverallSkyData } from '@/hooks';
import { formatAddress } from '@/utils';
import { Intent } from '@/lib/enums';
import { ROUTES } from '@/lib/routes';
import { retainOnNavigate } from '@/lib/navigation';
import { readPortfolioDecision, writePortfolioDecision } from '@/lib/portfolioDecisionCache';
import { PageHeading } from '@/components/ui/page-header';
import { Skeleton } from '@/components/ui/skeleton';
import { restrictionBannerState } from '../helpers/restrictionBanner';
import { buildSuppliedView } from '../helpers/suppliedView';
import { buildIdleSupplyInfo, buildIdleView } from '../helpers/idleView';
import { portfolioCallout, portfolioDecision, SIGNIFICANT_BALANCE_USD } from '../helpers/portfolioCallout';
import { useStablecoinBalances } from '../hooks/useStablecoinBalances';
import { SWITCH_BLOCKED, usePortfolioPositionActions } from '../hooks/usePortfolioPositionActions';
import { useSupplyAccess } from '../hooks/useSupplyAccess';
import { useWalletEarnings } from '../hooks/useWalletEarnings';
import { StablecoinEarningsCard } from './StablecoinEarningsCard';
import { PortfolioPositionsSection } from './PortfolioPositionsSection';
import { PortfolioRewardsSections } from './PortfolioRewardsSections';
import { PortfolioTransactionsSection } from './PortfolioTransactionsSection';
import { PortfolioStatistics } from './PortfolioStatistics';
import { RestrictionBanner } from './RestrictionBanner';
import { SavingsTvlCallout } from './SavingsTvlCallout';
import { AllocateStablecoinsBanner } from './AllocateStablecoinsBanner';
import { type PortfolioTab } from './PortfolioTabs';
import { setPendingNavIntent } from '@/modules/analytics/lib/navigationIntent';

/**
 * The Portfolio page for connected wallets: header, onboarding callout (or the
 * restriction banner, where the region takes no new supply), the
 * stablecoin earnings card and positions section. Sub-$10 users additionally
 * see the Sky-wide statistics at the bottom — the same promotional surface
 * disconnected visitors get (gated on the settled `callout` signal).
 */
export function ConnectedPortfolio() {
  // Matured markets included: they are still capital in the protocol, so
  // every Portfolio total, the carousel and the earnings popup read them from
  // the same view as the live positions (APP-532).
  const {
    positionRows: rows,
    hasPosition,
    endedRewardPositions,
    isLoading,
    isPositionsLoading,
    isPositionsError
  } = useEarnMarketplace();
  const { balances, isLoading: balancesLoading, isError: balancesError } = useStablecoinBalances();
  // APP-450: aggregated per-wallet earnings (Total earned / Earned this month
  // in the card footer, "Already earned" on each position card).
  const earnings = useWalletEarnings();
  // A region's restriction blocks new supply only: every position, total and
  // earnings figure below is the same as anywhere else (APP-737).
  const { supplyAccessFor, earnAccess } = useSupplyAccess();
  const savingsAccess = supplyAccessFor(Intent.SAVINGS_INTENT);
  const { data: overallSkyData, isLoading: skyDataLoading } = useOverallSkyData();
  const { address } = useConnection();
  const navigate = useNavigate();
  const { data: ensName } = useEnsName({ address, chainId: mainnet.id });

  // Supplied/Idle is shared across sections (earnings card + positions carousel).
  // Until the user picks a tab, it follows the cached decision when there is
  // one, else a data-derived default: Idle once it's settled that there's no
  // significant earn position. A manual choice then wins.
  const [userTab, setUserTab] = useState<PortfolioTab | null>(null);
  // The last settled decision for this address (APP-419), frozen at mount: it
  // renders on first paint and never swaps mid-view — fresh data only rewrites
  // the cache below, so a changed outcome applies on the next mount instead.
  // PortfolioPage keys this component by address, so one mount is one account.
  const [cachedDecision] = useState(() => readPortfolioDecision(address));

  const suppliedView = buildSuppliedView(rows);
  const idleView = buildIdleView(balances);
  // Best supply rate + venue count per token, for the idle table's rate badge.
  // Matured markets take no deposits, so they're not a venue.
  const idleSupplyInfo = buildIdleSupplyInfo(rows.filter(row => row.status !== 'matured'));

  // Sky Savings Rate as a decimal fraction (drives the Idle footer + projection).
  // undefined while the query is in flight — the copy would otherwise quote
  // "today's 0.00% Sky Savings Rate" as fact.
  const savingsRate = skyDataLoading
    ? undefined
    : overallSkyData?.skySavingsRatecRate
      ? parseFloat(overallSkyData.skySavingsRatecRate)
      : 0;
  // undefined while the query is in flight — the callout chips the figure.
  const savingsTvlUsd = skyDataLoading
    ? undefined
    : overallSkyData?.skySavingsRateTvl
      ? parseFloat(overallSkyData.skySavingsRateTvl)
      : 0;

  // Onboarding callout gates on family-wide totals, and only after both data
  // sources settle so it never flashes the wrong state.
  //
  // A returning address renders its cached decision instead of waiting. First
  // visit (no cache, or expired) keeps the optimistic fallback: the simulate
  // callout stands in while loading — its copy and button are static, only the
  // TVL figure is data (chipped until it lands) — so the card doesn't pop in
  // and shove the earnings card down. That pins the `simulate` outcome
  // exactly; `allocate` (taller banner) and `none` (slot collapses) still
  // shift — the winner can't be known while loading.
  // Matured PT counts: it is still the user's capital in the protocol.
  const depositedUsd = rows.reduce((acc, row) => acc + (row.position?.totalUsd ?? 0), 0);
  const idleTotalUsd = balances.reduce((acc, balance) => acc + balance.amountUsd, 0);
  const calloutLoading = isLoading || balancesLoading;
  const callout = cachedDecision
    ? cachedDecision.outcome
    : calloutLoading
      ? 'none'
      : portfolioCallout(depositedUsd, idleTotalUsd);
  const optimisticSimulate = !cachedDecision && calloutLoading;

  // The callouts pitch Savings, so they also need a region that can supply to
  // it; a restricted one gets its own banner in their place. It reads live
  // positions, never the cached decision: that knows no region, and calls a
  // small position none at all.
  const promosAvailable = savingsAccess === 'open';
  const restrictionBanner = restrictionBannerState({
    positions: suppliedView.positions,
    hasPosition,
    supplyAccessFor,
    earnAccess,
    isLoading,
    isPositionsLoading
  });
  // One call for the banner and the cards, so they can't disagree. A card whose
  // Withdraw is disabled (a Safe on another network) makes "you can withdraw
  // from each of them" false.
  const positionActions = usePortfolioPositionActions();
  const hasBlockedWithdraw = suppliedView.positions.some(
    position =>
      position.status !== 'matured' &&
      supplyAccessFor(position.intent) === 'restricted' &&
      positionActions.resolveWithdraw(position) === SWITCH_BLOCKED
  );
  // Nothing is claimed before the region is known. On a first visit a
  // placeholder keeps the slot; a cached decision paints nothing there instead,
  // since most returning wallets have no callout coming.
  const bannerPending =
    restrictionBanner === 'loading' ||
    (savingsAccess === 'loading' && !cachedDecision && (optimisticSimulate || callout !== 'none'));

  // Once every source settles, persist the computed decision for the next
  // mount — this is the only thing fresh data changes mid-view, so it also
  // refreshes an existing hint's outcome and TTL without touching the render.
  // Never off failed data: an errored source settles as empty/zero totals,
  // and caching that would freeze a wrong outcome for the TTL.
  useEffect(() => {
    if (!address || calloutLoading || isPositionsError || balancesError) return;
    writePortfolioDecision(address, portfolioDecision(depositedUsd, idleTotalUsd));
  }, [address, calloutLoading, isPositionsError, balancesError, depositedUsd, idleTotalUsd]);

  // A restricted holder's banner says "Your existing positions are listed
  // below", so the default is the tab that lists them, whatever their size or
  // the remembered tab.
  const tab =
    userTab ??
    (restrictionBanner === 'withdraw-only'
      ? 'supplied'
      : (cachedDecision?.tab ??
        (!isLoading && depositedUsd <= SIGNIFICANT_BALANCE_USD ? 'idle' : 'supplied')));

  const goToSavings = () => {
    setPendingNavIntent('card', ROUTES.EARN_SAVINGS);
    void navigate({ to: ROUTES.EARN_SAVINGS, search: retainOnNavigate });
  };

  const displayName = ensName ?? (address ? formatAddress(address) : undefined);

  // The desktop px-calc insets the page to the middle 10 columns of the design
  // grid: (100% + gutter)/12 = one column + one gutter, exact at any width.
  // Section rhythm per the comps (1036:189460 desktop / 486:20104 mobile):
  // no uniform gap — each block carries its own top margin, 48/80 (mobile/md)
  // between major sections, 120 desktop bottom padding.
  return (
    <div
      className="desktop:px-[calc((100%+32px)/12)] flex w-full flex-col py-4 md:pt-20 md:pb-30"
      data-testid="portfolio-page"
    >
      {/* Header (Patterns/Headers, Portfolio type 5034:20993): Label 5
          eyebrow over the Heading 3. The comp's network dropdown is gone
          (APP-547): there is no global network filter, positions carry their
          own chain mark instead. */}
      <div className="flex flex-col gap-2">
        {displayName && (
          <p className="font-circle text-fgSecondary text-sm leading-4 font-medium tracking-[-0.28px]">
            <Trans>Welcome back, {displayName}</Trans>
          </p>
        )}
        <PageHeading
          size="md"
          className="text-2xl leading-[26px] tracking-[-0.48px] md:text-[32px] md:leading-[35px] md:tracking-[-0.64px]"
        >
          <Trans>Your Stablecoin Savings</Trans>
        </PageHeading>
      </div>

      {/* Banner and earnings card group: 56/48 below the header, and a tight
          16 between banner and card when a callout shows (1036:188968). */}
      <div className="mt-14 flex flex-col gap-4 md:mt-12">
        {bannerPending && (
          <Skeleton
            className="h-[300px] w-full rounded-[28px] md:h-[156px]"
            data-testid="portfolio-banner-skeleton"
          />
        )}
        {restrictionBanner !== 'loading' && restrictionBanner !== 'none' && (
          <RestrictionBanner
            state={restrictionBanner}
            hasEndedFarm={endedRewardPositions.length > 0}
            hasBlockedWithdraw={hasBlockedWithdraw}
          />
        )}
        {(optimisticSimulate || callout === 'simulate') && promosAvailable && (
          <SavingsTvlCallout tvlUsd={savingsTvlUsd} savingsRate={savingsRate} />
        )}
        {callout === 'allocate' && promosAvailable && (
          <AllocateStablecoinsBanner
            // A cached `allocate` renders before the figures land — chip the
            // projection rather than flashing a $0/year built from empty data.
            idleUsd={balancesLoading || skyDataLoading ? undefined : idleTotalUsd}
            savingsRate={savingsRate}
            onAllocate={goToSavings}
          />
        )}

        <StablecoinEarningsCard
          suppliedView={suppliedView}
          suppliedLoading={isLoading}
          idleView={idleView}
          idleLoading={balancesLoading}
          savingsRate={savingsRate}
          savingsRestricted={savingsAccess === 'restricted'}
          earnings={earnings}
          products={rows}
          tab={tab}
          onTabChange={setUserTab}
        />
      </div>
      <div className="mt-12 md:mt-20">
        <PortfolioPositionsSection
          suppliedView={suppliedView}
          suppliedLoading={isLoading}
          idleView={idleView}
          idleSupplyInfo={idleSupplyInfo}
          idleLoading={balancesLoading}
          hasEarnPosition={hasPosition}
          earnings={earnings}
          positionActions={positionActions}
          tab={tab}
          onTabChange={setUserTab}
        />
      </div>

      {/* Claimable ecosystem + Merkl rewards, between the position cards and
          Transactions per the comp. Each section self-hides when empty. */}
      <PortfolioRewardsSections />

      {/* Portfolio-wide transactions (D8), after the position cards per the comp. */}
      <div className="mt-12 md:mt-20">
        <PortfolioTransactionsSection />
      </div>

      {/* Sub-$10 users get the same Sky-wide statistics as disconnected visitors. */}
      {callout !== 'none' && (
        <div className="mt-12 md:mt-20">
          <PortfolioStatistics />
        </div>
      )}
    </div>
  );
}
