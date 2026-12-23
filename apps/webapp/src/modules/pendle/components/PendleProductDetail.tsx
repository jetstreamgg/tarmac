import { Trans } from '@lingui/react/macro';
import { RateInfo } from '@/components/product/RateInfo';
import { AudioLines, Asterisk, Calendar, Vault, Droplet } from 'lucide-react';
import { ROUTES } from '@/lib/routes';
import { ProductAccessBadge } from '@/modules/geo-config/components/ProductRestriction';
import { usePositionAccess } from '@/modules/geo-config/hooks/usePositionAccess';
import { Intent } from '@/lib/enums';
import {
  type PendleMarketConfig,
  getPendleRateBreakdown,
  isMarketMatured,
  maturedPendleMarketName,
  useNow,
  usePendleMarketsApiData,
  usePendleUserPtBalances,
  useProductNetworks
} from '@/hooks';
import { formatDecimalPercentage, formatWholeUsd } from '@/utils';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { HeaderBadge } from '@/components/ui/page-header';
import { RiskTierDetailsTrigger } from '@/components/product/RiskTierDetails';
import { FixedYieldRateBreakdown } from '@/components/product/FixedYieldRateBreakdown';
import {
  ProductDetailTemplate,
  ProductDetailRow,
  DetailValue
} from '@/components/product/ProductDetailTemplate';
import { PendleDetailChart } from './PendleDetailChart';
import { PendlePositionCard } from './PendlePositionCard';
import { PendleTransactionsTable } from './PendleTransactionsTable';
import { PendleMaturityProgress } from './PendleMaturityProgress';
import { USER_RISKS_URL } from '@/lib/constants';
import { PendleAboutContent } from './PendleAboutContent';
import { formatTimeLeft } from '../utils/formatTimeLeft';
import { formatMaturity } from '@/modules/earn/helpers/formatMaturity';
import { remainingDaysToMaturity } from '@/modules/earn/helpers/daysToMaturity';

const MATURED_DETAIL_ROWS = new Set(['fixed-apy', 'underlying-apy', 'risk', 'maturity']);

export type PendleProductDetailProps = {
  market: PendleMarketConfig;
};

/**
 * Pendle market detail page (E1) — composes the reusable ProductDetailTemplate,
 * mirroring SavingsProductDetail/VaultProductDetail. Serves every live market
 * at /earn/fixed/:slug (PT-sUSDS is the design proof, Figma 486:33806/33942);
 * the $slug route resolves the slug and guards maturity before mounting this.
 */
export function PendleProductDetail({ market }: PendleProductDetailProps) {
  const networks = useProductNetworks(Intent.FIXED_INTENT);

  const { data: ptBalances, unreadMarkets } = usePendleUserPtBalances();
  const access = usePositionAccess(
    'fixed',
    !ptBalances || unreadMarkets.includes(market.marketAddress)
      ? undefined
      : (ptBalances[market.marketAddress] ?? 0n) > 0n
  );

  const { data: marketsApi, isLoading: statsLoading } = usePendleMarketsApiData();
  const stats = marketsApi?.[market.marketAddress];

  const expirySec = stats?.expirySec ?? market.expiry;
  // One instant for both, so the countdown and the day count can't straddle a
  // second boundary and disagree. `formatTimeLeft` bottoms out at minutes, so
  // a minute tick is as fine as the copy can show.
  const nowMs = useNow();
  const remainingSeconds = Math.max(0, expirySec - Math.floor(nowMs / 1000));
  const remainingDays = remainingDaysToMaturity(expirySec, nowMs);
  const maturityDateLabel = formatMaturity(expirySec);
  // Keyed on the registry expiry, like PendlePositionCard, so the rows and the
  // closed card swap on the same minute tick.
  const matured = isMarketMatured(market.expiry);
  // Set only while a boost campaign runs: the row then reads "Rate" and shows
  // the net figure with its breakdown (APP-717). Otherwise it is the plain
  // Fixed APY row.
  const breakdown = getPendleRateBreakdown(market, stats?.boost, stats?.impliedApy, nowMs);

  const allDetails: ProductDetailRow[] = [
    {
      id: 'fixed-apy',
      icon: <AudioLines className="h-3 w-3" />,
      label: breakdown ? <Trans>Rate</Trans> : <Trans>Fixed APY</Trans>,
      info: <RateInfo type="fixedYield" />,
      value: (
        <DetailValue
          loading={!matured && statsLoading}
          value={
            matured ? (
              <Trans>Ended</Trans>
            ) : breakdown ? (
              <FixedYieldRateBreakdown
                breakdown={breakdown}
                value={formatDecimalPercentage(breakdown.netRate)}
              />
            ) : stats?.impliedApy !== undefined ? (
              formatDecimalPercentage(stats.impliedApy)
            ) : undefined
          }
        />
      )
    },
    {
      id: 'underlying-apy',
      icon: <AudioLines className="h-3 w-3" />,
      label: <Trans>Underlying APY</Trans>,
      value: (
        <DetailValue
          loading={statsLoading}
          value={
            stats?.underlyingApy !== undefined ? formatDecimalPercentage(stats.underlyingApy) : undefined
          }
        />
      )
    },
    {
      id: 'risk',
      icon: <Asterisk className="h-3 w-3" />,
      label: <Trans>Risk profile</Trans>,
      // Tier + copy resolve through the profile registry (RISK_TIER_BY_PROFILE,
      // BL-07), so the marketplace and this page can't diverge.
      value: <RiskTierDetailsTrigger profile="fixed" />
    },
    {
      id: 'maturity',
      icon: <Calendar className="h-3 w-3" />,
      label: <Trans>Maturity</Trans>,
      value: (
        <span>
          {maturityDateLabel}{' '}
          <span className="text-textSecondary">
            {/* The day count floors, so the last stretch before expiry lands on
                0 — stated as "less than a day", since "(0 days)" would claim the
                market matures today, and a matured one already reads
                "(Matured)". One day gets its own branch so the plural never
                reads "1 days", matching FixedYieldTerm. */}
            {remainingSeconds <= 0 ? (
              <Trans>(Matured)</Trans>
            ) : remainingDays === 0 ? (
              <Trans>(less than a day)</Trans>
            ) : remainingDays === 1 ? (
              <Trans>(1 day)</Trans>
            ) : (
              <Trans>({remainingDays} days)</Trans>
            )}
          </span>
        </span>
      )
    },
    {
      id: 'tvl',
      icon: <Vault className="h-3 w-3" />,
      label: <Trans>TVL</Trans>,
      value: (
        <DetailValue
          loading={statsLoading}
          value={stats?.tvl !== undefined ? formatWholeUsd(stats.tvl) : undefined}
        />
      )
    },
    {
      id: 'liquidity',
      icon: <Droplet className="h-3 w-3" />,
      label: <Trans>AMM liquidity</Trans>,
      value: (
        <DetailValue
          loading={statsLoading}
          value={stats?.liquidity !== undefined ? formatWholeUsd(stats.liquidity) : undefined}
        />
      )
    }
  ];
  // A matured market takes no deposits and its AMM is wound down, so the TVL
  // and liquidity rows would only show stale figures. The fixed rate reads
  // "Ended" rather than Pendle's 0%; the underlying rate keeps accruing.
  const details = matured ? allDetails.filter(row => MATURED_DETAIL_ROWS.has(row.id)) : allDetails;

  return (
    <ProductDetailTemplate
      backHref={ROUTES.EARN}
      token={{
        icon: (
          <TokenIcon
            token={{ symbol: `PT-${market.underlyingSymbol}` }}
            width={48}
            className="h-12 w-12"
            showChainIcon={false}
          />
        ),
        status: 'success'
      }}
      title={matured ? maturedPendleMarketName(market) : market.name}
      titleBadges={
        <>
          <ProductAccessBadge access={access} />
          {/* Brand-colored mark from the design system (a bitmap in Figma too) —
              the monochrome <Pendle /> glyph reads wrong at badge size. */}
          <HeaderBadge size="s" icon={<img src="/images/pendle_logo.png" alt="" className="size-4" />}>
            <Trans>Powered by Pendle</Trans>
          </HeaderBadge>
        </>
      }
      // The DS date line under the title (5120:19542).
      titleSubtitle={
        <>
          {maturityDateLabel}
          {remainingSeconds > 0 && <> · {formatTimeLeft(remainingSeconds)}</>}
        </>
      }
      networkChainIds={networks}
      chart={<PendleDetailChart market={market} />}
      position={<PendlePositionCard market={market} access={access} />}
      details={details}
      afterDetails={{ title: <Trans>Maturity</Trans>, body: <PendleMaturityProgress market={market} /> }}
      about={{ body: <PendleAboutContent market={market} />, learnMoreHref: USER_RISKS_URL }}
      transactions={<PendleTransactionsTable market={market} />}
      transactionsTitle={<Trans>All transactions</Trans>}
    />
  );
}
