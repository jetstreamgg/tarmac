import type { ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { cn } from '@/lib/cn';
import { BP, useBreakpointIndex } from '@/hooks';
import { formatUsd } from '@/utils';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CellAmount, CellTokenIdle } from '@/components/ui/table-cells';
import { TransactionCard } from '@/components/product/TransactionCard';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import type { ClaimableReward } from '@/modules/claim';

/**
 * What the table draws of a reward. Every claim engine's `ClaimableReward`
 * fits; a reward claimed outside the app (Pendle's boost) needs no more.
 */
export type RewardsClaimTableRow = Pick<
  ClaimableReward,
  'id' | 'tokenSymbol' | 'tokenName' | 'formattedAmount'
> & {
  /** Omitted when the app has no price for the token: the USD line is then left out. */
  amountUsd?: number;
};

/**
 * Token cell (Figma 1036:190238): the 28px logo in its 36px ring, the symbol,
 * and the token's full name underneath — the same Token Idle cell the idle
 * stablecoins table uses, since the comp reuses that Table / Idle component.
 */
function tokenCell(reward: RewardsClaimTableRow) {
  return (
    <CellTokenIdle
      icon={
        <TokenIcon
          token={{ symbol: reward.tokenSymbol }}
          width={28}
          showChainIcon={false}
          className="h-7 w-7"
        />
      }
      symbol={reward.tokenSymbol}
      name={reward.tokenName}
    />
  );
}

/** Available-to-claim cell: 12px logo + amount over the USD value, right-aligned in the table (Figma 1036:190247). */
function amountCell(reward: RewardsClaimTableRow, className?: string) {
  return (
    <CellAmount
      className={className}
      icon={
        <TokenIcon
          token={{ symbol: reward.tokenSymbol }}
          width={12}
          showChainIcon={false}
          className="h-3 w-3"
        />
      }
      amount={reward.formattedAmount}
      usd={reward.amountUsd !== undefined ? formatUsd(reward.amountUsd) : undefined}
    />
  );
}

/**
 * The claimable-rewards table shared by the Portfolio's reward sections (Figma
 * Table / Idle 1036:190247): a row per reward token with a Claim CTA, or the
 * section's own row action.
 *
 * `ctaVariant` follows the section's row count — with a "Claim all" in the
 * heading the row buttons step down to secondary; as the only action in a
 * one-row section the row button is the primary. Below the md tier each row
 * becomes a TransactionCard, matching the idle table (no reward-specific mobile
 * comp exists).
 *
 * `renderCta` replaces the Claim button for rewards that are not claimed in
 * the app, such as a link out.
 */
export function RewardsClaimTable<T extends RewardsClaimTableRow = ClaimableReward>({
  rewards,
  ctaVariant,
  onClaim,
  renderCta,
  testId
}: {
  rewards: T[];
  ctaVariant: 'primary' | 'secondary';
  /** Omitted when no claim target is available; the row CTA then hides. */
  onClaim?: (reward: T) => void;
  renderCta?: (reward: T, variant: 'primary' | 'secondary') => ReactNode;
  testId: string;
}) {
  const { bpi } = useBreakpointIndex();

  const claimButton = (reward: T) =>
    renderCta
      ? renderCta(reward, ctaVariant)
      : onClaim && (
          <Button
            variant={ctaVariant}
            size="m"
            className="w-full"
            onClick={() => onClaim?.(reward)}
            data-testid="reward-claim-button"
          >
            <Trans>Claim</Trans>
          </Button>
        );

  if (bpi < BP.md) {
    return (
      <div data-testid={testId} className="flex w-full flex-col gap-0.5">
        {rewards.map((reward, index) => (
          <div
            key={reward.id}
            data-testid="reward-row"
            className={cn(
              'overflow-hidden',
              index === 0 && 'rounded-t-[20px]',
              index === rewards.length - 1 && 'rounded-b-[20px]'
            )}
          >
            <TransactionCard
              header={tokenCell(reward)}
              fields={[{ label: <Trans>Available to claim</Trans>, value: amountCell(reward) }]}
              footer={claimButton(reward)}
            />
          </div>
        ))}
      </div>
    );
  }

  return (
    <Table data-testid={testId}>
      <TableHeader>
        <TableRow>
          <TableHead>
            <Trans>Token</Trans>
          </TableHead>
          <TableHead className="w-[148px] text-right">
            <Trans>Available to claim</Trans>
          </TableHead>
          {/* The CTA column's header stays visually empty (Figma 1036:190252)
              but keeps an accessible name for screen readers. */}
          {/* Wide enough for the longest row action ("Claim on Pendle"), so the
              sections' tables keep the same columns when stacked. */}
          <TableHead className="w-[208px]">
            <span className="sr-only">
              <Trans>Actions</Trans>
            </span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rewards.map(reward => (
          <TableRow key={reward.id} data-testid="reward-row">
            <TableCell>{tokenCell(reward)}</TableCell>
            <TableCell>{amountCell(reward, 'items-end')}</TableCell>
            <TableCell className="px-6">{claimButton(reward)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
