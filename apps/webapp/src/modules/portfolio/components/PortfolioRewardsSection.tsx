import { ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { ClaimableReward } from '@/modules/claim';
import { RewardsClaimTable, type RewardsClaimTableRow } from './RewardsClaimTable';

// Each rewards section carries its own top margin rather than leaning on a
// wrapper: each self-hides when empty, and a wrapper would leave a stray gap
// behind a section that renders null. Same 48/80 section rhythm the rest of
// the Portfolio page uses (APP-443 item 5).
const SECTION = 'mt-12 flex flex-col gap-5 md:mt-20';

/**
 * One claimable-rewards section of the Portfolio (Figma 1036:190232 /
 * 1036:190243): a Heading-5 title, an optional "Claim all", and the rewards
 * table.
 *
 * The CTA hierarchy follows the row count: more than one reward puts the
 * primary on the heading's "Claim all" and steps the row buttons down to
 * secondary; a single reward hides "Claim all" and promotes its row button to
 * primary. `canClaimAll` only takes the button away — a section whose claim-all
 * would take more than one transaction (the Sky farms — one `getReward` per
 * farm) passes false while bundling is off. The row CTAs stay secondary there:
 * the hierarchy belongs to the row count, so several rows don't each claim the
 * primary just because the button above them is gone.
 *
 * Because the hierarchy flips as the read settles, the loading state renders a
 * skeleton of the same shape — heading row with a button-sized pill plus one
 * table-height bar — so the section doesn't jump. A settled section with no
 * rewards renders nothing.
 *
 * A section whose rewards are claimed outside the app passes `renderCta` for
 * the row action and leaves the claim handlers out; it has no "Claim all".
 */
export function PortfolioRewardsSection<T extends RewardsClaimTableRow = ClaimableReward>({
  title,
  rewards,
  isLoading,
  onClaim,
  onClaimAll,
  canClaimAll = !!onClaimAll,
  renderCta,
  testId
}: {
  title: ReactNode;
  rewards: T[];
  isLoading: boolean;
  onClaim?: (reward: T) => void;
  onClaimAll?: () => void;
  /** False where claiming the whole section isn't a single transaction. */
  canClaimAll?: boolean;
  /** Row action in place of the Claim button, given the variant the row count calls for. */
  renderCta?: (reward: T, variant: 'primary' | 'secondary') => ReactNode;
  testId: string;
}) {
  if (isLoading && rewards.length === 0) {
    return (
      <section data-testid={`${testId}-skeleton`} className={SECTION}>
        {/* The pill placeholder holds the heading row at its 40px button height
            so the row doesn't grow when a multi-reward "Claim all" arrives. */}
        <div className="flex min-h-10 items-center justify-between gap-6">
          <Heading>{title}</Heading>
          {canClaimAll && (
            <Skeleton
              className="h-10 w-[92px] shrink-0 rounded-full"
              data-testid={`${testId}-claim-all-skeleton`}
            />
          )}
        </div>
        <Skeleton className="h-[122px] w-full rounded-[24px]" />
      </section>
    );
  }

  if (rewards.length === 0) return null;

  const multiple = rewards.length > 1;

  return (
    <section data-testid={testId} className={SECTION}>
      <div className="flex min-h-10 items-center justify-between gap-6">
        <Heading>{title}</Heading>
        {multiple && canClaimAll && (
          <Button
            variant="primary"
            size="m"
            onClick={onClaimAll}
            className="shrink-0"
            data-testid={`${testId}-claim-all`}
          >
            <Trans>Claim all</Trans>
          </Button>
        )}
      </div>
      <RewardsClaimTable
        rewards={rewards}
        ctaVariant={multiple ? 'secondary' : 'primary'}
        onClaim={onClaim}
        renderCta={renderCta}
        testId={`${testId}-table`}
      />
    </section>
  );
}

/** Heading 5 from md (24/26/-0.48), Heading 6 below — the Earn section-title scale. */
function Heading({ children }: { children: ReactNode }) {
  return (
    <h2 className="text-fgPrimary font-circle text-xl leading-[22px] font-medium tracking-[-0.4px] md:text-2xl md:leading-[26px] md:tracking-[-0.48px]">
      {children}
    </h2>
  );
}
