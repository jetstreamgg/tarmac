import * as React from 'react';
import * as SheetPrimitive from '@radix-ui/react-dialog';
import { XIcon } from 'lucide-react';

import { cn } from '@/lib/cn';
import { OpenModalMarker } from '@/hooks/ui/useOpenModals';
import { useRestoreFocusOnClose } from '@/hooks/ui/useRestoreFocusOnClose';
import { useClosedWhileAccessGateUp } from './accessGateHold';

function Sheet({ open, ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  // Nothing may open over the Wallet blocked gate: see accessGateHold.ts.
  return <SheetPrimitive.Root data-slot="sheet" open={useClosedWhileAccessGateUp(open)} {...props} />;
}

function SheetTrigger({ ...props }: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({ ...props }: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({ ...props }: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

function SheetOverlay({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        // Same scrim recipe as DialogOverlay: DS components/modals/bg-overlay +
        // "background blur-full" (Figma 1292:63542, the mobile Modal Overlay —
        // CSS blur(100px), Figma halves the stored radius 200). Near-transparent
        // modal cards (bg-secondary) rely on this frost to be legible.
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:ease-out-quint data-[state=closed]:ease-in-out-quart bg-modalOverlay fixed inset-0 z-50 backdrop-blur-[100px] data-[state=closed]:duration-300 data-[state=open]:duration-300',
        className
      )}
      {...props}
    />
  );
}

function SheetContent({
  className,
  children,
  side = 'right',
  hideCloseButton = false,
  closeButtonClassName,
  closeIconClassName,
  overlayClassName,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: 'top' | 'right' | 'bottom' | 'left';
  hideCloseButton?: boolean;
  closeButtonClassName?: string;
  closeIconClassName?: string;
  /** Extra classes on the scrim, e.g. to opt a panel out of the frosted overlay. */
  overlayClassName?: string;
}) {
  const restoreFocus = useRestoreFocusOnClose({ onOpenAutoFocus, onCloseAutoFocus });
  return (
    <SheetPortal>
      <SheetOverlay className={overlayClassName} />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        className={cn(
          // Motion (Figma: Sky App: UI 1598:75751): the panel travels its full
          // width in 300ms each way, and the two directions are deliberately
          // different curves — it arrives decisively on quint and leaves evenly
          // on quart. Opening was 500ms on a blanket ease-in-out.
          //
          // The duration is scoped to the state variants, not left bare: a
          // plain `duration-*` sets the same property `animate-in` does, and
          // loses to it on source order — measured opening at animate-in's own
          // 150ms default. The variant outranks it.
          //
          // `transition-[transform,opacity]` is gone with it. Nothing here
          // transitions — enter and exit are keyframe animations — and having
          // both meant the transform kept moving after the animation ended,
          // measurably stretching the open past 400ms. transition-none makes
          // that explicit: the `duration-*`/`ease-*` variants also set the
          // transition properties, which with the UA default `all` would
          // re-create a blanket 300ms transition (see DialogContent).
          'bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:ease-out-quint data-[state=closed]:ease-in-out-quart fixed z-50 flex flex-col gap-4 shadow-lg transition-none data-[state=closed]:duration-300 data-[state=open]:duration-300',
          side === 'right' &&
            'data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm',
          side === 'left' &&
            'data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm',
          side === 'top' &&
            'data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top inset-x-0 top-0 h-auto border-b',
          side === 'bottom' &&
            'data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom inset-x-0 bottom-0 h-auto border-t',
          className
        )}
        {...restoreFocus}
        {...props}
      >
        <OpenModalMarker />
        {children}
        {!hideCloseButton && (
          <SheetPrimitive.Close
            className={cn(
              'data-[state=open]:bg-secondary focus-visible:outline-focusRing absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none',
              closeButtonClassName
            )}
          >
            <XIcon className={cn('size-4', closeIconClassName)} />
            <span className="sr-only">Close</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-header" className={cn('flex flex-col gap-1.5 p-4', className)} {...props} />;
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="sheet-footer" className={cn('mt-auto flex flex-col gap-2 p-4', className)} {...props} />
  );
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn('text-foreground font-circle font-medium', className)}
      {...props}
    />
  );
}

function SheetDescription({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription
};
