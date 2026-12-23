import type { ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useConnection } from 'wagmi';
import { ArrowUpFromLine, Eye } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ProductStat } from '@/components/product/ProductCard';
import { useCustomConnectModal } from '@/modules/ui/hooks/useCustomConnectModal';
import { limitedAccessLearnMoreProps } from '../limitedAccessInfo';
import { useJurisdictionLabel } from '../hooks/useJurisdictionLabel';
import type { ProductAccess } from '../hooks/useProductAccess';

/**
 * How a product page shows that the user's region can't supply to it (Figma "US
 * Market Restrictions" 5068:95457): the title badge, the position card's note,
 * the supply card's Availability stat and Learn more button, and the wallet
 * drawer's note.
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

function RestrictionNote({
  children,
  testId = 'withdraw-only-note',
  closesDialog = false
}: {
  children: ReactNode;
  testId?: string;
  /**
   * The note sits in a dialog (the wallet drawer), which this closes first: the
   * modal doesn't stack on it. Focus then returns to what opened that dialog.
   */
  closesDialog?: boolean;
}) {
  const learnMore = (
    <button
      {...limitedAccessLearnMoreProps}
      className="text-fgBrand focus-visible:outline-focusRing cursor-pointer rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2"
      data-testid="restriction-note-learn-more"
    >
      <Trans>Learn more</Trans>
    </button>
  );
  return (
    <p className="text-fgSecondary text-xs leading-[18px]" data-testid={testId}>
      {children}{' '}
      {closesDialog ? <DialogPrimitive.Close asChild>{learnMore}</DialogPrimitive.Close> : learnMore}
    </p>
  );
}

/** Under a restricted position card's Withdraw button. */
export function WithdrawOnlyNote() {
  const jurisdiction = useJurisdictionLabel();
  return (
    <RestrictionNote>
      {jurisdiction ? (
        <Trans>Supplying isn&apos;t available in {jurisdiction}. You can still withdraw your assets.</Trans>
      ) : (
        <Trans>
          We couldn&apos;t verify your region, so Earn products are unavailable. You can still withdraw your
          assets.
        </Trans>
      )}
    </RestrictionNote>
  );
}

/** Fixed Yield's version: leaving before maturity and waiting for it pay differently. */
export function FixedYieldWithdrawOnlyNote() {
  const jurisdiction = useJurisdictionLabel();
  return (
    <RestrictionNote>
      {jurisdiction ? (
        <Trans>
          Supplying isn&apos;t available in {jurisdiction}. You can withdraw now at the current position value
          or claim the full amount at maturity.
        </Trans>
      ) : (
        <Trans>
          We couldn&apos;t verify your region, so Earn products are unavailable. You can withdraw now at the
          current position value or claim the full amount at maturity.
        </Trans>
      )}
    </RestrictionNote>
  );
}

/**
 * The wallet drawer's note, about Earn as a whole; render it inside the drawer
 * only, since its "Learn more" closes the dialog around it. Waits for the positions, and
 * when they can't be read (`access` undefined) holds for a holder and a
 * non-holder alike. Portfolio is named only to a holder it lists in full.
 */
export function EarnAccessNote({
  access,
  hasUnlistedPosition
}: {
  access: ProductAccess | undefined;
  /** Portfolio has no card for one of the wallet's positions, e.g. an ended farm. */
  hasUnlistedPosition: boolean;
}) {
  const jurisdiction = useJurisdictionLabel();
  if (access === 'loading' || access === 'full') return null;
  const isListedHolder = access === 'withdraw-only' && !hasUnlistedPosition;
  if (!jurisdiction) {
    return (
      <RestrictionNote testId="earn-access-note" closesDialog>
        {isListedHolder ? (
          <Trans>
            We couldn&apos;t verify your region, so Earn products are unavailable. You can still withdraw from
            your existing positions in Portfolio and stake SKY.
          </Trans>
        ) : access === 'view-only' ? (
          <Trans>
            We couldn&apos;t verify your region, so Earn products are unavailable. You can still view your
            balances, stake SKY and convert or bridge your tokens.
          </Trans>
        ) : (
          <Trans>
            We couldn&apos;t verify your region, so Earn products are unavailable. You can still withdraw from
            any position you hold and stake SKY.
          </Trans>
        )}
      </RestrictionNote>
    );
  }
  return (
    <RestrictionNote testId="earn-access-note" closesDialog>
      {isListedHolder ? (
        <Trans>
          Sky.money Earn products aren&apos;t available in {jurisdiction}, so you can&apos;t supply new
          assets. You can still withdraw from your existing positions in Portfolio and stake SKY.
        </Trans>
      ) : access === 'view-only' ? (
        <Trans>
          Sky.money Earn products aren&apos;t available in {jurisdiction}, so you can&apos;t supply
          stablecoins. You can still view your balances, stake SKY and convert or bridge your tokens.
        </Trans>
      ) : (
        <Trans>
          Sky.money Earn products aren&apos;t available in {jurisdiction}, so you can&apos;t supply new
          assets. You can still withdraw from any position you hold and stake SKY.
        </Trans>
      )}
    </RestrictionNote>
  );
}

/** Takes the place of a view-only supply card's rate and idle balance. */
export function AvailabilityStat() {
  const jurisdiction = useJurisdictionLabel();
  return (
    <ProductStat size="lg" label={<Trans>Availability</Trans>}>
      <span data-testid="product-availability">
        {jurisdiction ? (
          <Trans>Not available in {jurisdiction}</Trans>
        ) : (
          <Trans>Unavailable: we couldn&apos;t verify your region</Trans>
        )}
      </span>
    </ProductStat>
  );
}

function RestrictionLearnMoreButton() {
  return (
    <Button
      {...limitedAccessLearnMoreProps}
      variant="secondary"
      size="l"
      className="w-full"
      data-testid="restriction-learn-more"
    >
      <Trans>Learn more</Trans>
    </Button>
  );
}

/** Only connects: unlike Supply's, this click has no action to resume afterwards. */
function RestrictionConnectButton() {
  const connect = useCustomConnectModal();
  return (
    <Button
      variant="primary"
      size="l"
      className="w-full"
      onClick={connect}
      data-testid="restriction-connect-wallet"
    >
      <Trans>Connect wallet</Trans>
    </Button>
  );
}

/**
 * Takes the place of a view-only supply card's Supply button. Without a wallet
 * it asks for one, so a returning holder finds their position (Figma 5068:95655).
 */
export function ViewOnlyAction() {
  const { isConnected } = useConnection();
  return isConnected ? <RestrictionLearnMoreButton /> : <RestrictionConnectButton />;
}
