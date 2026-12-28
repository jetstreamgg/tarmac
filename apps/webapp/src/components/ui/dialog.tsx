import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';

import { cn } from '@/lib/cn';
import { OpenModalMarker } from '@/hooks/ui/useOpenModals';
import { useRestoreFocusOnClose } from '@/hooks/ui/useRestoreFocusOnClose';
import { useClosedWhileAccessGateUp } from './accessGateHold';

const Dialog = ({ open, ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) => {
  // Nothing may open over the Wallet blocked gate: see accessGateHold.ts.
  return <DialogPrimitive.Root open={useClosedWhileAccessGateUp(open)} {...props} />;
};

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

/**
 * Overlay class for a modal that replaces another modal in the same commit:
 * the scrim mounts already up instead of fading in over the uncovered page.
 * `!` beats the overlay's own `animate-in`; the exit animation is untouched.
 */
export const SCRIM_HANDOFF_OVERLAY_CLASS = 'data-[state=open]:animate-none!';

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> & { className?: string }
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      // DS effect "background blur-full" (Figma 5579:22935 → CSS blur(100px);
      // the raw effect stores radius 200, which Figma halves in its CSS
      // translation): the scrim fully frosts the page; the modal card is a
      // near-transparent tint over it, so the frosting must come from here.
      // The scrim fades on the same 300ms curve as the card it sits under: in
      // the comp (Figma: Sky App: UI 1598:75901) the whole modal layer is one
      // fading wrapper, and only the card additionally rises.
      'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:ease-out-quint data-[state=closed]:ease-in-out-quart bg-modalOverlay fixed inset-0 z-50 backdrop-blur-[100px] data-[state=closed]:duration-300 data-[state=open]:duration-300',
      className
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    className?: string;
    /**
     * Extra classes on the scrim. The card and the scrim are siblings in the
     * portal, so lifting a dialog out of the shared z-50 tier takes a class on
     * both — see the terms modal (APP-534), which has to clear the toast stack
     * and the cookie banner.
     */
    overlayClassName?: string;
  }
>(({ className, overlayClassName, children, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const restoreFocus = useRestoreFocusOnClose({ onOpenAutoFocus, onCloseAutoFocus });
  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          // outline-hidden: Radix focuses the content container when nothing
          // inside autofocuses, and a non-pointer open (deep link, keyboard)
          // makes that focus :focus-visible — suppress the panel's UA ring, as
          // PopoverContent does; interactive children keep their own rings.
          // Motion (Figma: Sky App: UI 1598:75901): the card fades while rising
          // 40px — `slide-*-bottom-10` is exactly that 2.5rem — over 300ms,
          // arriving on quint and leaving on quart. It replaces a zoom-95 at
          // 200ms, which the comp does not do: there is no scale anywhere in it.
          // The rise composes with the centering offset rather than fighting it,
          // because Tailwind's translate utilities set the `translate` property
          // while the animation drives `transform`.
          //
          // transition-none: the `duration-*` and `ease-*` variants below set
          // `transition-duration`/`transition-timing-function` as well as the
          // animation ones (both utilities share the class names), and with the
          // UA default `transition-property: all` that is a 300ms transition on
          // every property — so a `left` that changed after mount tweened while
          // the `50%` half jumped, and the card rose on a diagonal (APP-563 #2).
          // Nothing on the card is meant to transition: enter and exit are
          // keyframes.
          //
          // The card centres on the page, not the viewport: under the lock the
          // root releases its scrollbar gutter (globals.css) so the scrim can
          // cover the whole window, body keeps the bar's width as a margin, and
          // the card backs off by half of it. It reads `--page-scrollbar-gutter`
          // — the root's constant measurement, there before any dialog can
          // open — and NOT the lock-keyed `--page-released-gutter`: that one
          // flips a frame after the card mounts (react-remove-scroll sets the
          // lock attribute from an effect), and a `left` that changes after
          // mount is exactly what rose on a diagonal. A dialog only exists
          // under its own lock, so the constant is the right value for it
          // from the first frame. 0 with overlay bars.
          'bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:slide-out-to-bottom-10 data-[state=open]:slide-in-from-bottom-10 data-[state=open]:ease-out-quint data-[state=closed]:ease-in-out-quart fixed top-[50%] left-[calc(50%-var(--page-scrollbar-gutter,0px)/2)] z-50 grid max-h-[calc(100dvh-2rem)] w-auto min-w-[90%] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto overscroll-contain rounded-[24px] px-5 py-4 shadow-lg outline-hidden transition-none data-[state=closed]:duration-300 data-[state=open]:duration-300 sm:min-w-[640px] sm:px-10 sm:py-8',
          className
        )}
        {...restoreFocus}
        {...props}
      >
        <OpenModalMarker />
        {children}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { className?: string }) => (
  <div className={cn('flex flex-col space-y-1.5 text-left', className)} {...props} />
);
DialogHeader.displayName = 'DialogHeader';

const DialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { className?: string }) => (
  <div
    className={cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', className)}
    {...props}
  />
);
DialogFooter.displayName = 'DialogFooter';

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title> & { className?: string }
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('font-circle text-lg leading-none font-medium tracking-tight', className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description> & { className?: string }
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description ref={ref} className={cn('', className)} {...props} />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription
};
