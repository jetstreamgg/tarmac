import { useEffect, useState } from 'react';
import { Trans } from '@lingui/react/macro';
import { useConnection } from 'wagmi';
import { Button } from '@/components/ui/button';
import { ResponsiveModalDescription, ResponsiveModalTitle } from '@/components/ui/responsive-modal';
import { useEligibilityInfoRequested } from '@/hooks/ui/useEligibilityInfo';
import { IllustrationCancel } from '@/modules/icons/IllustrationCancel';
import { MODAL_EXIT_MS } from '@/modules/ui/animation/constants';
import { useConnectedContext } from '@/modules/ui/context/ConnectedContext';
import { useJurisdictionLabel } from '../hooks/useJurisdictionLabel';
import { useLimitedAccessNotice } from '../hooks/useLimitedAccessNotice';
import { useIsUnobstructed, useRequestLapse } from '../hooks/useModalTurn';
import { clearLimitedAccessInfoRequest, useLimitedAccessInfoRequested } from '../limitedAccessInfo';
import { AccessList, RegionModal } from './RegionModal';

/**
 * Tells a user in a restricted region what they can and can't do (Figma: Sky
 * App: UI 5068:95492). It opens two ways:
 * - on its own, once per browser, with an "I confirm" button;
 * - from a restriction's "Learn more" (`requestLimitedAccessInfo`), as often as
 *   asked, without that button. Closing it then also counts as seen, so the
 *   automatic one never follows it.
 *
 * It waits its turn rather than stacking on another screen: the app loader, the
 * connect and terms steps, the eligibility modal, and any other modal, sheet or
 * drawer all finish first. If one opens while it is up, it steps aside. The page-load
 * notifications in turn wait for it (useAppOrchestration).
 */
export function LimitedAccessModal({ loaderCovering }: { loaderCovering: boolean }) {
  const { isDue, dismiss } = useLimitedAccessNotice();
  const isRequested = useLimitedAccessInfoRequested();
  const jurisdiction = useJurisdictionLabel();
  const { status } = useConnection();
  const { isAuthorized, isConnectedAndAcceptedTerms, vpnData } = useConnectedContext();
  // The eligibility modal is asked directly: like this one it is untracked.
  const eligibilityRequested = useEligibilityInfoRequested();
  const isUnobstructed = useIsUnobstructed(loaderCovering) && !eligibilityRequested;

  // `connecting` and `reconnecting` wait too: they may lead to the terms modal.
  const connectionSettled =
    status === 'disconnected' || (status === 'connected' && isConnectedAndAcceptedTerms);
  const isClear =
    isDue &&
    isUnobstructed &&
    // Until the IP check answers, the "Access blocked" screen may still come up.
    isAuthorized &&
    !vpnData.vpnIsLoading &&
    connectionSettled;

  // Held for one modal exit, so the card doesn't rise over the one it waited for.
  const [isHeld, setIsHeld] = useState(true);
  if (!isClear && !isHeld) setIsHeld(true);
  useEffect(() => {
    if (!isClear) return;
    const id = setTimeout(() => setIsHeld(false), MODAL_EXIT_MS);
    return () => clearTimeout(id);
  }, [isClear]);

  // A request opens as soon as nothing is in the way: the user asked, so there
  // is no terms step or IP check to wait for.
  const isRequestClear = isRequested && isUnobstructed;
  const open = isRequestClear || (isClear && !isHeld);

  useRequestLapse(isRequested, isRequestClear, clearLimitedAccessInfoRequest);

  // Latched while open, so the "I confirm" button doesn't appear in the
  // closing card once the request is cleared.
  const [isInfo, setIsInfo] = useState(false);
  if (open && isInfo !== isRequestClear) setIsInfo(isRequestClear);

  // Either way of closing records the notice as seen, for a verified region.
  const close = () => {
    dismiss();
    clearLimitedAccessInfoRequest();
  };

  return (
    <RegionModal
      open={open}
      onClose={close}
      illustration={<IllustrationCancel tone="light" boxSize={62} />}
      // On its own it shows once, so a stray click on the scrim must not spend
      // it. Asked for, it closes like any other modal.
      closeOnOutsideClick={isInfo}
      testId="limited-access-modal"
    >
      <div className="flex flex-col gap-6 p-5 sm:p-8">
        <div className="flex flex-col gap-2.5">
          <ResponsiveModalTitle className="text-fgPrimary font-circle text-lg leading-5.5 font-medium tracking-[-0.36px]">
            {jurisdiction ? (
              <Trans>Limited access in your jurisdiction</Trans>
            ) : (
              <Trans>Limited access</Trans>
            )}
          </ResponsiveModalTitle>
          <ResponsiveModalDescription className="text-fgSecondary text-xs leading-[18px]">
            {jurisdiction ? (
              <Trans>
                Access to certain features on sky.money may be restricted depending on your jurisdiction.
                Supplying to Earn products is currently unavailable in {jurisdiction}. You may not supply any
                further assets, but you can withdraw the assets you supplied.
              </Trans>
            ) : (
              // Only a "Learn more" opens it here: on its own it needs a
              // verified region. No jurisdiction is named, since none is known.
              <Trans>
                Access to certain features on sky.money may be restricted depending on your jurisdiction. We
                couldn&apos;t verify your region, so Earn products are unavailable. You may not supply any
                further assets, but you can withdraw the assets you supplied.
              </Trans>
            )}
          </ResponsiveModalDescription>
        </div>
        <AccessList kind="available" items={['browse', 'stake', 'convert', 'withdraw']} />
        <AccessList kind="unavailable" items={['supply']} />
      </div>

      {!isInfo && (
        <div className="px-5 pt-3 pb-5 sm:px-8 sm:pb-8">
          <Button variant="primary" size="xl" className="w-full" onClick={close}>
            <Trans>I confirm</Trans>
          </Button>
        </div>
      )}
    </RegionModal>
  );
}
