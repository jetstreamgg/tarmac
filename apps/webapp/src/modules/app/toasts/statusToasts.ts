import { toast } from '@/components/ui/use-toast';
import { holdToastsExpanded } from '@/components/ui/toastStack';
import { cn } from '@/lib/cn';
import { createStatusToastQueue, STATUS_TOAST_DURATION, type StatusToastContent } from './statusToastQueue';

const COVER_FLAG = 'data-app-loader-cover';

// The one-line status toast (Figma 5388:21124, 5388:21158): the design-system
// toast with a 32px illustration and a Label 4 title, as wide as its text.
// Sonner's stylesheet fixes the width and the icon box at higher specificity,
// hence the important markers. At 600px and under sonner makes every toast
// span the screen, and the title wraps.
const TOAST_CLASS =
  'min-w-0! transition-[transform,translate,opacity,height,box-shadow]! min-[601px]:w-fit! min-[601px]:max-w-[420px]';
const ONE_LINE_CLASS = 'min-[601px]:max-w-none! min-[601px]:[&_[data-title]]:whitespace-nowrap';
const WRAPPING_CLASS = 'min-[601px]:w-[420px]!';
// Holds its slot in the stack unseen, then fades and rises into it.
const HIDDEN_CLASS = 'invisible opacity-0! translate-y-3 pointer-events-none';
const ICON_CLASS = 'size-8! m-0! [&_svg]:m-0!';

function showStatusToast(
  id: string,
  { title, icon, duration, wraps }: StatusToastContent,
  { hidden, onClose }: { hidden: boolean; onClose: () => void }
) {
  toast(title, {
    id,
    icon,
    // A hidden toast is waiting for its reveal, which sets the real duration.
    duration: hidden ? Infinity : (duration ?? STATUS_TOAST_DURATION),
    onDismiss: onClose,
    onAutoClose: onClose,
    classNames: {
      toast: cn(TOAST_CLASS, wraps ? WRAPPING_CLASS : ONE_LINE_CLASS, hidden && HIDDEN_CLASS),
      icon: ICON_CLASS
    }
  });
}

/** The app's connect and network toasts go through this one queue. */
export const statusToasts = createStatusToastQueue({
  show: showStatusToast,
  holdExpanded: holdToastsExpanded,
  isCovered: () => document.documentElement.hasAttribute(COVER_FLAG),
  onUncovered: callback => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      if (root.hasAttribute(COVER_FLAG)) return;
      observer.disconnect();
      callback();
    });
    observer.observe(root, { attributes: true, attributeFilter: [COVER_FLAG] });
    return () => observer.disconnect();
  }
});
