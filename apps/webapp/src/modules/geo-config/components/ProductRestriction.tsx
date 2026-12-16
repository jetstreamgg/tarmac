import type { ReactNode } from 'react';
import { ArrowUpFromLine, Eye } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ProductStat } from '@/components/product/ProductCard';
import { RESTRICTION_LEARN_MORE_URL } from '../constants';
import { useJurisdictionLabel } from '../hooks/useJurisdictionLabel';
import type { ProductAccess } from '../hooks/useProductAccess';

/**
 * How a product page shows that the user's region can't supply to it (Figma "US
 * Market Restrictions" 5068:95457): the title badge, the position card's note,
 * and the supply card's Availability stat and Learn more button.
 */

/** Title badge; renders nothing unless the product is restricted. */
export function ProductAccessBadge({ access }: { access: ProductAccess }) {
  if (access === 'withdraw-only') {
    return (
      <Badge variant="warning" data-testid="withdraw-only-badge">
        <ArrowUpFromLine className="size-3" aria-hidden />
        <Trans>Withdraw only</Trans>
      </Badge>
    );
  }
  if (access === 'view-only') {
    return (
      <Badge variant="warning" data-testid="view-only-badge">
        <Eye className="size-3" aria-hidden />
        <Trans>View only</Trans>
      </Badge>
    );
  }
  return null;
}

function RestrictionNote({ children }: { children: ReactNode }) {
  return (
    <p className="text-fgSecondary text-xs leading-[18px]" data-testid="withdraw-only-note">
      {children}{' '}
      <a
        href={RESTRICTION_LEARN_MORE_URL}
        target="_blank"
        rel="noreferrer"
        className="text-fgBrand focus-visible:outline-focusRing rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <Trans>Learn more</Trans>
      </a>
    </p>
  );
}

/** Under a restricted position card's Withdraw button. */
export function WithdrawOnlyNote() {
  const jurisdiction = useJurisdictionLabel();
  return (
    <RestrictionNote>
      <Trans>Supplying isn&apos;t available in {jurisdiction}. You can still withdraw your funds.</Trans>
    </RestrictionNote>
  );
}

/** Fixed Yield's version: leaving before maturity and waiting for it pay differently. */
export function FixedYieldWithdrawOnlyNote() {
  const jurisdiction = useJurisdictionLabel();
  return (
    <RestrictionNote>
      <Trans>
        Supplying isn&apos;t available in {jurisdiction}. You can withdraw now at the current position value
        or claim the full amount at maturity.
      </Trans>
    </RestrictionNote>
  );
}

/** Takes the place of a view-only supply card's rate and idle balance. */
export function AvailabilityStat() {
  const jurisdiction = useJurisdictionLabel();
  return (
    <ProductStat size="lg" label={<Trans>Availability</Trans>}>
      <span data-testid="product-availability">
        <Trans>Not available in {jurisdiction}</Trans>
      </span>
    </ProductStat>
  );
}

/** Takes the place of a view-only supply card's Supply button. */
export function RestrictionLearnMoreButton() {
  return (
    <Button asChild variant="secondary" size="l" className="w-full">
      <a
        href={RESTRICTION_LEARN_MORE_URL}
        target="_blank"
        rel="noreferrer"
        data-testid="restriction-learn-more"
      >
        <Trans>Learn more</Trans>
      </a>
    </Button>
  );
}
