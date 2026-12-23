import * as React from 'react';
import { Toaster as Sonner, type ToastClassnames } from 'sonner';
import { Failure } from '@/modules/icons';
import { Info, X } from 'lucide-react';
import { ToastSuccessIcon } from '@/components/toast/ToastSuccessIcon';
import { cn } from '@/lib/cn';
import { useCookieConsent } from '@/modules/analytics/context/CookieConsentContext';
import { useToastsExpanded } from './toastStack';

type ToasterProps = React.ComponentProps<typeof Sonner>;

// Design-system Toast (Figma Components/Toast 5075:17183): bg-tertiary glass
// at 16px radius and 16px padding, a Label 4 title over a Body 7 fg-secondary
// description, and the status icon on a 34px success disc (statusSuccessBg
// fill, statusSuccessBorder ring, bare 16px check). The DS only draws the
// success disc; error/info keep their existing glyphs until the DS types them.
// Sonner's own stylesheet paints [data-sonner-toast][data-styled] with
// var(--normal-bg)/border/shadow at higher specificity than one utility
// class, so the properties it sets carry Tailwind's important marker.

const SONNER_DEFAULT_OFFSET = 32;
export const BANNER_BOTTOM_MARGIN = 16; // banner's bottom-4
export const BANNER_TOAST_GAP = 12;

const Toaster = ({ className, toastOptions, ...props }: ToasterProps) => {
  const { bannerHeight } = useCookieConsent();
  // On only while two status toasts are up together (statusToastQueue).
  const expand = useToastsExpanded();
  const bottomOffset =
    bannerHeight > 0 ? BANNER_BOTTOM_MARGIN + bannerHeight + BANNER_TOAST_GAP : SONNER_DEFAULT_OFFSET;
  const defaultClassNames: ToastClassnames = {
    // Motion (Figma: Sky App: UI 1598:76070): the toast slides its own height
    // up from the bottom edge and leaves the same way, ~300ms each way on
    // easeInOutQuart.
    //
    // That direction is what sonner already does natively — it drives a `--y`
    // custom property between translateY(100%) and translateY(0), flipping the
    // sign on removal — so this only retimes it off sonner's 400ms default.
    // The `!` is required: sonner's own [data-sonner-toast] rule ships in a
    // stylesheet it injects at runtime, which lands after ours.
    //
    // The comp animates y alone, but sonner's opacity fade is kept
    // deliberately: the toaster is not a clipping container, so a toast that
    // only translated would still be visible sitting below its resting place.
    //
    // NOTE: the classes removed here — data-[state=open]:animate-in and its
    // siblings — never applied. They are Radix Toast's state model; sonner
    // marks toasts with data-mounted/data-removed and has no data-state at
    // all, so those rules had matched nothing since the sonner migration.
    toast:
      'group flex items-center! gap-3! rounded-2xl! bg-bgTertiary! border-none! shadow-none! text-fgPrimary! p-4! pr-12! backdrop-blur-[20px] min-w-[356px] md:min-w-[420px] max-w-[420px] duration-300! ease-in-out-quart! data-[expanded=false]:overflow-hidden',
    title: 'font-circle text-base leading-[18px]! font-medium tracking-[-0.32px] text-fgPrimary!',
    description: 'font-graphik text-[11px] leading-4! font-normal text-fgSecondary! mt-1',
    icon: 'size-auto! shrink-0',
    actionButton:
      'inline-flex h-8 shrink-0 items-center justify-center rounded-md border bg-transparent px-3 font-circle text-sm font-medium transition-colors hover:bg-secondary disabled:pointer-events-none disabled:opacity-50',
    cancelButton:
      'inline-flex h-8 shrink-0 items-center justify-center rounded-md border bg-transparent px-3 font-circle text-sm font-medium transition-colors hover:bg-secondary disabled:pointer-events-none disabled:opacity-50',
    // transform-none (not translate-none): sonner hangs its close button off
    // the corner via `transform: translate(-35%,-35%)`, which the translate
    // property doesn't reset. 24px box 12px from the right edge, centered
    // on the toast's height like the icon and the text (Figma 72).
    closeButton:
      'text-fgSecondary! hover:text-fgPrimary! absolute right-3! left-auto! top-[calc(50%-12px)]! transform-none! flex items-center justify-center rounded-md bg-transparent! border-none! p-1! opacity-100 transition-colors hover:opacity-100 h-6! w-6!',
    content: ''
  };

  const mergedClassNames: ToastClassnames = {
    toast: cn(defaultClassNames.toast, toastOptions?.classNames?.toast),
    title: cn(defaultClassNames.title, toastOptions?.classNames?.title),
    description: cn(defaultClassNames.description, toastOptions?.classNames?.description),
    icon: cn(defaultClassNames.icon, toastOptions?.classNames?.icon),
    actionButton: cn(defaultClassNames.actionButton, toastOptions?.classNames?.actionButton),
    cancelButton: cn(defaultClassNames.cancelButton, toastOptions?.classNames?.cancelButton),
    closeButton: cn(defaultClassNames.closeButton, toastOptions?.classNames?.closeButton),
    content: cn(defaultClassNames.content, toastOptions?.classNames?.content)
  };

  return (
    <Sonner
      // `vt-shell-toaster`: captured alongside the page during a route
      // transition so the page's snapshots — painted in the top layer, above
      // every z-index in the document — pass behind the toasts instead of over
      // them (same mechanism as the mobile navbar, rules in globals.css). Inert
      // outside a running transition.
      className={cn('vt-shell-toaster !z-40', className)}
      position="bottom-right"
      visibleToasts={5}
      expand={expand}
      gap={14}
      // The toaster hangs off the viewport's right edge, which under a scroll
      // lock is the released scrollbar column's outer edge (globals.css);
      // adding `--page-released-gutter` (0 at rest) keeps the stack put when
      // a dialog opens over it. The value lands in sonner's --offset-right.
      offset={{
        bottom: bottomOffset,
        right: `calc(${SONNER_DEFAULT_OFFSET}px + var(--page-released-gutter, 0px))`
      }}
      mobileOffset={{ bottom: bottomOffset }}
      closeButton={true}
      icons={{
        success: <ToastSuccessIcon />,
        error: <Failure />,
        info: <Info size={20} className="text-textEmphasis" />,
        close: <X size={16} className="text-text" />
      }}
      toastOptions={{
        ...toastOptions,
        classNames: mergedClassNames
      }}
      {...props}
    />
  );
};

export { Toaster };
