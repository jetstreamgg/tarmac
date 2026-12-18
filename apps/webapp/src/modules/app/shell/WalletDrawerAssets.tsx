import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Trans } from '@lingui/react/macro';
import { QueryParams } from '@/lib/constants';
import { EARN_OPPORTUNITIES_HASH, ROUTES } from '@/lib/routes';
import { retainOnNavigate } from '@/lib/navigation';
import { formatDecimalPercentage, formatNumber, formatUsd } from '@/utils';
import { Text } from '@/modules/layout/components/Typography';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { RateBadge } from '@/components/ui/RateBadge';
import { cn } from '@/lib/cn';
import { EarnAccessNote, ProductAccessBadge } from '@/modules/geo-config/components/ProductRestriction';
import { useWalletDrawerAssets, type WalletDrawerAsset } from './useWalletDrawerAssets';

/**
 * The drawer's Assets tab: a row per drawer token (zero balances included)
 * with the best earn rate as a badge and a hover-revealed "Start earning" CTA
 * that deep-links into the Earn list (or Stake for SKY). Where the region can't
 * supply a token, it moves to a "Not available" group of plain balance rows
 * (Figma 5068:96171, 5068:97160).
 */
export function WalletDrawerAssets() {
  const navigate = useNavigate();
  const { assets, earnAccess, hasUnlistedPosition, isLoading } = useWalletDrawerAssets();

  // Deep-link to the Earn list pre-filtered by the chosen token (keeps the
  // active network); the anchor lands it past the hero, at the opportunities
  // table (APP-487). SKY earns through staking, so it routes to Stake instead.
  const onStartEarning = (symbol: string) => {
    if (symbol === 'SKY') {
      void navigate({ to: ROUTES.STAKE, search: retainOnNavigate });
    } else {
      void navigate({
        to: ROUTES.EARN,
        search: prev => ({ ...retainOnNavigate(prev), [QueryParams.Token]: symbol }),
        hash: EARN_OPPORTUNITIES_HASH
      });
    }
  };

  if (isLoading && assets.every(asset => asset.amountUsd === 0)) {
    return (
      <div className="flex flex-col gap-2 px-2 py-3 md:p-4" data-testid="wallet-drawer-assets">
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="h-16 rounded-2xl" />
        ))}
      </div>
    );
  }

  const restricted = assets.filter(asset => asset.isRestricted);

  const renderRows = (group: WalletDrawerAsset[]) =>
    group.map(asset => (
      <AssetRow
        key={asset.symbol}
        asset={asset}
        // Names the one thing left to do where Earn is closed (5068:96450).
        ctaLabel={
          restricted.length > 0 && asset.symbol === 'SKY' ? (
            <Trans>Stake SKY</Trans>
          ) : (
            <Trans>Put {asset.symbol} to work</Trans>
          )
        }
        onStartEarning={() => onStartEarning(asset.symbol)}
      />
    ));

  if (restricted.length === 0) {
    return (
      <div className="flex flex-col" data-testid="wallet-drawer-assets">
        {renderRows(assets)}
      </div>
    );
  }

  return (
    // min-h-full lets the note sit at the foot of the desktop drawer.
    <div className="flex min-h-full flex-col gap-5" data-testid="wallet-drawer-assets">
      <AssetGroup testId="wallet-drawer-available" title={<Trans>Available</Trans>}>
        {renderRows(assets.filter(asset => !asset.isRestricted))}
      </AssetGroup>
      <AssetGroup
        testId="wallet-drawer-unavailable"
        title={<Trans>Not available</Trans>}
        badge={earnAccess && <ProductAccessBadge access={earnAccess} />}
      >
        {renderRows(restricted)}
      </AssetGroup>
      <div className="mt-auto px-2 pb-2 md:px-4 md:pb-4">
        <EarnAccessNote access={earnAccess} hasUnlistedPosition={hasUnlistedPosition} />
      </div>
    </div>
  );
}

function AssetGroup({
  title,
  badge,
  testId,
  children
}: {
  title: ReactNode;
  badge?: ReactNode;
  testId: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1" data-testid={testId}>
      {/* As tall as the badge, so the rows hold still when it lands. */}
      <div className="flex h-6 items-center gap-2 px-2 md:px-4">
        <h3 className="text-fgSecondary text-xs leading-[18px]">{title}</h3>
        {badge}
      </div>
      <div className="flex flex-col">{children}</div>
    </section>
  );
}

function AssetRow({
  asset,
  ctaLabel,
  onStartEarning
}: {
  asset: WalletDrawerAsset;
  ctaLabel: ReactNode;
  onStartEarning: () => void;
}) {
  // Light's fg-secondary is nearly its fg-primary, so a dimmed row goes a step lighter there.
  const valueColor = asset.isRestricted ? 'text-fgSecondary light:text-fgTertiary' : 'text-text';
  const captionColor = asset.isRestricted ? 'text-textSecondary light:text-fgTertiary' : 'text-textSecondary';
  return (
    <div
      className={cn(
        'rounded-2xl px-2 py-3 md:p-4',
        !asset.isRestricted && 'group focus-within:bg-glassSurface hover:bg-glassSurface transition-colors'
      )}
      data-testid={`wallet-drawer-asset-${asset.symbol.toLowerCase()}`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="border-borderTertiary flex size-9 shrink-0 items-center justify-center rounded-full border-[1.5px]">
            <TokenIcon token={{ symbol: asset.symbol }} width={28} showChainIcon={false} className="size-7" />
          </span>
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <Text
                tag="span"
                className={cn(
                  'font-circle text-base leading-[18px] font-medium tracking-tight md:text-lg md:leading-[22px]',
                  valueColor
                )}
              >
                {asset.symbol}
              </Text>
              {asset.bestRate !== undefined && asset.bestRate > 0 && (
                <RateBadge>
                  {asset.multipleVenues ? (
                    <Trans>up to {formatDecimalPercentage(asset.bestRate)}</Trans>
                  ) : (
                    formatDecimalPercentage(asset.bestRate)
                  )}
                </RateBadge>
              )}
            </div>
            <Text
              tag="span"
              variant="captionSm"
              className={cn('text-[11px] leading-4 md:text-xs', captionColor)}
            >
              {asset.name}
            </Text>
          </div>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          <Text
            tag="span"
            className={cn(
              'font-circle text-base leading-[18px] font-medium tracking-tight md:text-lg md:leading-[22px]',
              valueColor
            )}
          >
            {formatNumber(asset.amount)}
          </Text>
          <Text
            tag="span"
            variant="captionSm"
            className={cn('text-[11px] leading-4 md:text-xs', captionColor)}
          >
            {formatUsd(asset.amountUsd)}
          </Text>
        </div>
      </div>
      {asset.canEarn && (
        <div className="grid grid-rows-[0fr] opacity-0 transition-all duration-200 group-focus-within:grid-rows-[1fr] group-focus-within:opacity-100 group-hover:grid-rows-[1fr] group-hover:opacity-100">
          {/* The padding keeps the button's ring inside the reveal's clip. */}
          <div className="-mx-1 -mb-1 overflow-hidden px-1 pb-1">
            <Button
              variant="primary"
              size="m"
              className="mt-4 w-full"
              onClick={onStartEarning}
              data-testid={`wallet-drawer-earn-${asset.symbol.toLowerCase()}`}
            >
              {ctaLabel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
