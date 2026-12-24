import { Trans } from '@lingui/react/macro';
import { cn } from '@/lib/cn';
import { BP, useBreakpointIndex } from '@/hooks';
import { formatDecimalPercentage, formatNumber, formatUsd } from '@/utils';
import { Button } from '@/components/ui/button';
import { InfoTooltip } from '@/components/InfoTooltip';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CellAmount, CellBadge, CellTokenIdle } from '@/components/ui/table-cells';
import { TransactionCard } from '@/components/product/TransactionCard';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { useJurisdictionLabel } from '@/modules/geo-config/hooks/useJurisdictionLabel';
import type { SupplyAccess } from '../hooks/useSupplyAccess';
import { STABLECOIN_PEG_BADGE, type IdleSupplyInfo, type IdleToken } from '../helpers/idleView';

function tokenCell(token: IdleToken, info: IdleSupplyInfo | undefined, supplyAccess: SupplyAccess) {
  const pegBadge = STABLECOIN_PEG_BADGE[token.symbol];
  return (
    <CellTokenIdle
      icon={
        <TokenIcon token={{ symbol: token.symbol }} width={28} showChainIcon={false} className="h-7 w-7" />
      }
      symbol={token.symbol}
      badges={
        // What the token could accrue is no use to someone who can't supply it
        // (Figma 5068:97064 draws no badges).
        supplyAccess === 'open' && (
          <>
            {info?.bestRate !== undefined && (
              <CellBadge tone="success">
                {info.venueCount > 1 ? (
                  <Trans>up to {formatDecimalPercentage(info.bestRate)}</Trans>
                ) : (
                  formatDecimalPercentage(info.bestRate)
                )}
              </CellBadge>
            )}
            {pegBadge && <CellBadge>{pegBadge}</CellBadge>}
          </>
        )
      }
      name={token.name}
    />
  );
}

function balanceCell(token: IdleToken) {
  return (
    <CellAmount
      icon={
        <TokenIcon token={{ symbol: token.symbol }} width={12} showChainIcon={false} className="h-3 w-3" />
      }
      amount={formatNumber(token.amount)}
      usd={formatUsd(token.amountUsd)}
    />
  );
}

function SupplyCell({
  access,
  canWithdraw,
  onSupply
}: {
  access: SupplyAccess;
  /** The wallet holds an Earn position, so the tooltip can say it stays withdrawable. */
  canWithdraw: boolean;
  onSupply: () => void;
}) {
  const jurisdiction = useJurisdictionLabel();

  if (access === 'loading') return <Skeleton className="h-10 w-full rounded-full" />;
  if (access === 'open') {
    return (
      <Button variant="primary" size="m" className="w-full" onClick={onSupply}>
        <Trans>Supply</Trans>
      </Button>
    );
  }
  return (
    <InfoTooltip
      title={
        jurisdiction ? <Trans>Limited access in your jurisdiction</Trans> : <Trans>Limited access</Trans>
      }
      content={
        jurisdiction ? (
          canWithdraw ? (
            <Trans>
              Supplying isn&apos;t available in {jurisdiction}. You can still withdraw your assets.
            </Trans>
          ) : (
            <Trans>Supplying isn&apos;t available in {jurisdiction}.</Trans>
          )
        ) : canWithdraw ? (
          <Trans>
            We couldn&apos;t verify your region, so Earn products are unavailable. You can still withdraw your
            assets.
          </Trans>
        ) : (
          <Trans>We couldn&apos;t verify your region, so Earn products are unavailable.</Trans>
        )
      }
      trigger={
        // aria-disabled, not disabled: a disabled button takes no focus or hover,
        // so the tooltip would be out of reach. These classes are the variant's
        // own disabled look.
        <Button
          variant="primary"
          size="m"
          aria-disabled
          className="text-fgTertiary from-glassSurface to-glassSurface w-full border-transparent after:hidden"
          data-testid="idle-supply-disabled"
        >
          <Trans>Supply</Trans>
        </Button>
      }
    />
  );
}

/**
 * The Portfolio "Idle" view of the positions section (Figma Table/Idle
 * 5178:37659): a row per held stablecoin (Token Idle cell with best-rate +
 * 1:1-parity badges, Amount cell, full-width Supply CTA) that deep-links to
 * the Earn list filtered by that token. Below the md tier each row becomes a
 * TransactionCard (no Idle-specific mobile comp — the shared card pattern,
 * flagged on APP-371 for design review).
 */
export function IdleStablecoinsTable({
  tokens,
  supplyInfo,
  supplyAccess,
  hasEarnPosition,
  onSupply
}: {
  tokens: IdleToken[];
  supplyInfo: Map<string, IdleSupplyInfo>;
  supplyAccess: SupplyAccess;
  /**
   * Whether the wallet holds an Earn position; undefined while unknown. The
   * disabled Supply's tooltip mentions withdrawing only to a known holder.
   */
  hasEarnPosition: boolean | undefined;
  onSupply: (symbol: string) => void;
}) {
  const { bpi } = useBreakpointIndex();
  const canWithdraw = hasEarnPosition === true;

  if (bpi < BP.md) {
    return (
      <div data-testid="idle-stablecoins-table" className="mt-8 flex w-full flex-col gap-0.5">
        {tokens.map((token, index) => (
          <div
            key={token.symbol}
            data-testid="idle-row"
            className={cn(
              'overflow-hidden',
              index === 0 && 'rounded-t-[20px]',
              index === tokens.length - 1 && 'rounded-b-[20px]'
            )}
          >
            <TransactionCard
              header={tokenCell(token, supplyInfo.get(token.symbol), supplyAccess)}
              fields={[{ label: <Trans>Balance</Trans>, value: balanceCell(token) }]}
              footer={
                <SupplyCell
                  access={supplyAccess}
                  canWithdraw={canWithdraw}
                  onSupply={() => onSupply(token.symbol)}
                />
              }
            />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="mt-8">
      <Table data-testid="idle-stablecoins-table">
        <TableHeader>
          <TableRow>
            <TableHead>
              <Trans>Token</Trans>
            </TableHead>
            <TableHead className="w-[148px]">
              <Trans>Balance</Trans>
            </TableHead>
            {/* The CTA column's header stays visually empty (Figma) but keeps
                an accessible name for screen readers. */}
            <TableHead className="w-[148px]">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tokens.map(token => (
            <TableRow key={token.symbol} data-testid="idle-row">
              <TableCell>{tokenCell(token, supplyInfo.get(token.symbol), supplyAccess)}</TableCell>
              <TableCell>{balanceCell(token)}</TableCell>
              <TableCell className="px-4">
                <SupplyCell
                  access={supplyAccess}
                  canWithdraw={canWithdraw}
                  onSupply={() => onSupply(token.symbol)}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
