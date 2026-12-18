import type { ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { retainOnNavigate } from '@/lib/navigation';
import { ROUTES } from '@/lib/routes';
import { Button } from '@/components/ui/button';
import { PromoBanner } from '@/components/product/PromoBanner';
import { RESTRICTION_LEARN_MORE_URL } from '@/modules/geo-config/constants';
import { NoResults } from '@/modules/icons';
import { useJurisdictionLabel } from '@/modules/geo-config/hooks/useJurisdictionLabel';
import type { RestrictionBannerState } from '../helpers/restrictionBanner';

function EarnPageLink({ children }: { children?: ReactNode }) {
  return (
    <Link to={ROUTES.EARN} search={retainOnNavigate} className="text-fgPrimary underline">
      {children}
    </Link>
  );
}

/**
 * What a user in a restricted region can do with their portfolio (Figma
 * 5220:79957 withdraw only, 5220:81838 view only). Takes the savings promo's place.
 */
export function RestrictionBanner({
  state,
  hasEndedFarm,
  hasBlockedWithdraw
}: {
  state: Exclude<RestrictionBannerState, 'loading' | 'none'>;
  /** The wallet also holds an ended farm, which has no card on Portfolio. */
  hasEndedFarm: boolean;
  /** A listed position's Withdraw is disabled: a Safe on another network. Its card says why. */
  hasBlockedWithdraw: boolean;
}) {
  const jurisdiction = useJurisdictionLabel();
  const withdrawOnly = state !== 'view-only';

  return (
    <PromoBanner
      dataTestId={withdrawOnly ? 'portfolio-withdraw-only-banner' : 'portfolio-view-only-banner'}
      illustrationClassName="size-24 md:size-[116px] md:p-2.5"
      illustration={
        withdrawOnly ? (
          <img src="/illustrations/illustration-savings-1.png" alt="" className="size-full" />
        ) : (
          <NoResults className="size-full" aria-hidden />
        )
      }
      heading={
        <h2 className="font-circle text-fgPrimary text-lg leading-[22px] font-medium tracking-[-0.36px]">
          {withdrawOnly ? (
            <Trans>Your Earn positions are withdraw only</Trans>
          ) : (
            <Trans>Earn products are view only</Trans>
          )}
        </h2>
      }
      subtitle={
        <p className="text-fgSecondary -mt-1 max-w-[560px] text-xs leading-[18px]">
          {state === 'withdraw-only' ? (
            <>
              {jurisdiction && hasBlockedWithdraw ? (
                <Trans>
                  Sky.money Earn products are unavailable in {jurisdiction}, so you can&apos;t add new assets.
                  Your existing positions are listed below.
                </Trans>
              ) : jurisdiction ? (
                <Trans>
                  Sky.money Earn products are unavailable in {jurisdiction}, so you can&apos;t add new assets.
                  Your existing positions are listed below, and you can withdraw from each of them.
                </Trans>
              ) : hasBlockedWithdraw ? (
                <Trans>
                  We couldn&apos;t verify your region, so Earn products are unavailable. Your existing
                  positions are listed below.
                </Trans>
              ) : (
                <Trans>
                  We couldn&apos;t verify your region, so Earn products are unavailable. Your existing
                  positions are listed below, and you can withdraw from each of them.
                </Trans>
              )}
              {hasEndedFarm && (
                <>
                  {' '}
                  <Trans>
                    Withdraw from ended rewards on the <EarnPageLink>Earn page</EarnPageLink>.
                  </Trans>
                </>
              )}
            </>
          ) : withdrawOnly && jurisdiction ? (
            <Trans>
              Sky.money Earn products are unavailable in {jurisdiction}, so you can&apos;t add new assets. You
              can still withdraw your existing positions from the <EarnPageLink>Earn page</EarnPageLink>.
            </Trans>
          ) : withdrawOnly ? (
            <Trans>
              We couldn&apos;t verify your region, so Earn products are unavailable. You can still withdraw
              your existing positions from the <EarnPageLink>Earn page</EarnPageLink>.
            </Trans>
          ) : !jurisdiction ? (
            <Trans>
              We couldn&apos;t verify your region, so Earn products are unavailable. You can still view your
              stablecoin balances and explore products.
            </Trans>
          ) : (
            <Trans>
              You can view your stablecoin balances and explore products, but supplying isn&apos;t available
              in {jurisdiction}.
            </Trans>
          )}
        </p>
      }
      action={
        <Button asChild variant="secondary" size="xl" className="w-full shrink-0 md:w-auto">
          <a
            href={RESTRICTION_LEARN_MORE_URL}
            target="_blank"
            rel="noreferrer"
            data-testid="portfolio-restriction-learn-more"
          >
            <Trans>Learn more</Trans>
          </a>
        </Button>
      }
    />
  );
}
