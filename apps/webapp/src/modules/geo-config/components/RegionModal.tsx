import { type ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import { Button } from '@/components/ui/button';
import { ResponsiveModal, ResponsiveModalContent } from '@/components/ui/responsive-modal';
import { Close, SuccessCheck } from '@/modules/icons';
import { IllustrationCancel } from '@/modules/icons/IllustrationCancel';
import { UntrackedModal } from '@/hooks/ui/useOpenModals';

/**
 * The card the limited access and eligibility modals share (Figma: Sky App: UI
 * 5068:95492, 5512:9886): a sky header with an illustration, a close button
 * over it, the content below. A bottom sheet on phones.
 *
 * Untracked: both ask `useIsAnotherModalOpen` to wait their turn, so neither
 * may count itself.
 */
export function RegionModal({
  open,
  onClose,
  illustration,
  closeOnOutsideClick = true,
  testId,
  children
}: {
  open: boolean;
  onClose: () => void;
  illustration: ReactNode;
  closeOnOutsideClick?: boolean;
  testId: string;
  children: ReactNode;
}) {
  return (
    <UntrackedModal>
      <ResponsiveModal open={open} onOpenChange={next => !next && onClose()}>
        <ResponsiveModalContent
          // Focus the dialog, not its close button: a focused button would show
          // its ring unprompted when the modal opens on its own at page load.
          onOpenAutoFocus={event => {
            event.preventDefault();
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          }}
          onInteractOutside={event => !closeOnOutsideClick && event.preventDefault()}
          // Above the toasts and the cookie banner, like the terms modal.
          overlayClassName="z-[1000]"
          className="bg-bgSecondary z-[1000] flex flex-col gap-0 p-0 sm:p-0 md:w-[500px] md:min-w-0 md:rounded-[28px]"
          data-testid={testId}
        >
          <div className="shrink-0 p-2">
            <div className="relative flex h-[169px] items-center justify-center overflow-hidden rounded-[21px]">
              <img
                src="/illustrations/limited-access-sky.webp"
                alt=""
                className="absolute inset-0 size-full object-cover"
              />
              <div className="relative flex size-[86px] items-center justify-center rounded-full bg-white/10 backdrop-blur-[1px]">
                {illustration}
              </div>
            </div>
          </div>

          <Button
            variant="secondary"
            size="iconM"
            className="text-fgConsistent absolute top-8 right-8"
            aria-label={t`Close`}
            onClick={onClose}
            data-testid={`${testId}-close`}
          >
            <Close className="size-4" />
          </Button>

          {children}
        </ResponsiveModalContent>
      </ResponsiveModal>
    </UntrackedModal>
  );
}

/** What a region's users can or can't do. Both modals draw from this one list. */
const ACCESS_ITEMS = {
  browse: <Trans>Browse products and rates</Trans>,
  supply: <Trans>Supply assets to Earn products</Trans>,
  stake: <Trans>Stake SKY</Trans>,
  convert: <Trans>Convert and bridge stablecoins</Trans>,
  withdraw: <Trans>Withdraw assets from existing positions</Trans>
};
export type AccessItem = keyof typeof ACCESS_ITEMS;

export function AccessList({ kind, items }: { kind: 'available' | 'unavailable'; items: AccessItem[] }) {
  return (
    <div className="flex flex-col gap-2" data-testid={`access-list-${kind}`}>
      <p className="text-fgSecondary text-xs leading-[18px]">
        {kind === 'available' ? <Trans>Available</Trans> : <Trans>Unavailable</Trans>}
      </p>
      <ul className="flex flex-col gap-2">
        {items.map(item => (
          <li
            key={item}
            className="text-fgPrimary font-circle flex items-center gap-2 text-sm leading-4 font-medium tracking-[-0.28px]"
          >
            <span className="shrink-0">
              {kind === 'available' ? (
                <SuccessCheck className="size-5" aria-hidden />
              ) : (
                <IllustrationCancel boxSize={20} />
              )}
            </span>
            {ACCESS_ITEMS[item]}
          </li>
        ))}
      </ul>
    </div>
  );
}
