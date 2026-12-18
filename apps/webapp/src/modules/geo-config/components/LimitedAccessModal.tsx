import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import { useConnection } from 'wagmi';
import { Button } from '@/components/ui/button';
import {
  ResponsiveModal,
  ResponsiveModalContent,
  ResponsiveModalDescription,
  ResponsiveModalTitle
} from '@/components/ui/responsive-modal';
import { Close, SuccessCheck } from '@/modules/icons';
import { IllustrationCancel } from '@/modules/icons/IllustrationCancel';
import { UntrackedModal, useIsAnotherModalOpen } from '@/hooks/ui/useOpenModals';
import { MODAL_EXIT_MS } from '@/modules/ui/animation/constants';
import { useConnectedContext } from '@/modules/ui/context/ConnectedContext';
import { useConnectModal } from '@/modules/ui/context/ConnectModalContext';
import { useTransaction } from '@/modules/ui/context/TransactionContext';
import { useJurisdictionLabel } from '../hooks/useJurisdictionLabel';
import { useLimitedAccessNotice } from '../hooks/useLimitedAccessNotice';
import { clearLimitedAccessInfoRequest, useLimitedAccessInfoRequested } from '../limitedAccessInfo';

function ListItem({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="text-fgPrimary font-circle flex items-center gap-2 text-sm leading-4 font-medium tracking-[-0.28px]">
      <span className="shrink-0">{icon}</span>
      {children}
    </li>
  );
}

const can = <SuccessCheck className="size-5" aria-hidden />;

/** How long a "Learn more" request waits for another modal to leave before it lapses. */
const REQUEST_WAIT_MS = 1000;

/**
 * Tells a user in a restricted region what they can and can't do (Figma: Sky
 * App: UI 5068:95492). It opens two ways:
 * - on its own, once per browser, with an "I understand" button;
 * - from a restriction's "Learn more" (`requestLimitedAccessInfo`), as often as
 *   asked, without that button. Closing it then also counts as seen, so the
 *   automatic one never follows it.
 *
 * It waits its turn rather than stacking on another screen: the app loader, the
 * connect and terms steps, and any other modal, sheet or drawer all finish
 * first. If one opens while it is up, it steps aside. The page-load
 * notifications in turn wait for it (useAppOrchestration).
 */
export function LimitedAccessModal({ loaderCovering }: { loaderCovering: boolean }) {
  const { isDue, dismiss } = useLimitedAccessNotice();
  const isRequested = useLimitedAccessInfoRequested();
  const jurisdiction = useJurisdictionLabel();
  const { status } = useConnection();
  const { isAuthorized, isConnectedAndAcceptedTerms, vpnData } = useConnectedContext();
  const { isOpen: connectModalOpen } = useConnectModal();
  const { isModalOpen: transactionModalOpen } = useTransaction();
  const anotherModalOpen = useIsAnotherModalOpen();

  // The two contexts are asked as well as the registry: each can be "open"
  // before its dialog has mounted (a lazy chunk, a wallet's own overlay).
  const isUnobstructed = !loaderCovering && !connectModalOpen && !transactionModalOpen && !anotherModalOpen;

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

  // A request doesn't outlive its moment: it lapses if another modal keeps it
  // waiting (the wallet drawer it was made from takes 300ms to leave), or opens
  // over it. Otherwise it would come up later, unasked.
  const wasRequestShown = useRef(false);
  useEffect(() => {
    if (!isRequested) {
      wasRequestShown.current = false;
      return;
    }
    if (isRequestClear) {
      wasRequestShown.current = true;
      return;
    }
    if (wasRequestShown.current) {
      clearLimitedAccessInfoRequest();
      return;
    }
    const id = setTimeout(clearLimitedAccessInfoRequest, REQUEST_WAIT_MS);
    return () => clearTimeout(id);
  }, [isRequested, isRequestClear]);
  // Unmounting drops a pending request with it.
  useEffect(() => clearLimitedAccessInfoRequest, []);

  // Latched while open, so the "I understand" button doesn't appear in the
  // closing card once the request is cleared.
  const [isInfo, setIsInfo] = useState(false);
  if (open && isInfo !== isRequestClear) setIsInfo(isRequestClear);

  // Either way of closing records the notice as seen, for a verified region.
  const close = () => {
    dismiss();
    clearLimitedAccessInfoRequest();
  };

  return (
    <UntrackedModal>
      <ResponsiveModal open={open} onOpenChange={next => !next && close()}>
        <ResponsiveModalContent
          // Focus the dialog, not its close button: it opens on its own at page
          // load, where a focused button would show its ring unprompted.
          onOpenAutoFocus={event => {
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          }}
          // On its own it shows once, so a stray click on the scrim must not
          // spend it. Asked for, it closes like any other modal.
          onInteractOutside={event => !isInfo && event.preventDefault()}
          // Above the toasts and the cookie banner, like the terms modal.
          overlayClassName="z-[1000]"
          className="bg-bgSecondary z-[1000] flex flex-col gap-0 p-0 sm:p-0 md:w-[500px] md:min-w-0 md:rounded-[28px]"
          data-testid="limited-access-modal"
        >
          <div className="shrink-0 p-2">
            <div className="relative flex h-[169px] items-center justify-center overflow-hidden rounded-[21px]">
              <img
                src="/illustrations/limited-access-sky.webp"
                alt=""
                className="absolute inset-0 size-full object-cover"
              />
              <div className="relative flex size-[86px] items-center justify-center rounded-full bg-white/10 backdrop-blur-[1px]">
                <IllustrationCancel tone="light" boxSize={62} />
              </div>
            </div>
          </div>

          <Button
            variant="secondary"
            size="iconM"
            className="text-fgConsistent absolute top-8 right-8"
            aria-label={t`Close`}
            onClick={close}
            data-testid="limited-access-modal-close"
          >
            <Close className="size-4" />
          </Button>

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
                    Supplying to Earn products is currently unavailable in {jurisdiction}. You may not supply
                    any further assets, but you can withdraw the assets you supplied.
                  </Trans>
                ) : (
                  // Only a "Learn more" opens it here: on its own it needs a
                  // verified region. No jurisdiction is named, since none is known.
                  <Trans>
                    Access to certain features on sky.money may be restricted depending on your jurisdiction.
                    We couldn&apos;t verify your region, so Earn products are unavailable. You may not supply
                    any further assets, but you can withdraw the assets you supplied.
                  </Trans>
                )}
              </ResponsiveModalDescription>
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-fgSecondary text-xs leading-[18px]">
                <Trans>You can</Trans>
              </p>
              <ul className="flex flex-col gap-2">
                <ListItem icon={can}>
                  <Trans>Browse products and rates</Trans>
                </ListItem>
                <ListItem icon={can}>
                  <Trans>Stake SKY</Trans>
                </ListItem>
                <ListItem icon={can}>
                  <Trans>Convert and bridge stablecoins</Trans>
                </ListItem>
                <ListItem icon={can}>
                  <Trans>Withdraw assets from existing positions</Trans>
                </ListItem>
              </ul>
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-fgSecondary text-xs leading-[18px]">
                <Trans>You cannot</Trans>
              </p>
              <ul>
                <ListItem icon={<IllustrationCancel boxSize={20} />}>
                  <Trans>Supply assets to Earn products</Trans>
                </ListItem>
              </ul>
            </div>
          </div>

          {!isInfo && (
            <div className="px-5 pt-3 pb-5 sm:px-8 sm:pb-8">
              <Button variant="primary" size="xl" className="w-full" onClick={close}>
                <Trans>I understand</Trans>
              </Button>
            </div>
          )}
        </ResponsiveModalContent>
      </ResponsiveModal>
    </UntrackedModal>
  );
}
