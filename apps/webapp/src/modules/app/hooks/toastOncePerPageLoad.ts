import { toastWithClose, type ToastOptions } from '@/components/ui/use-toast';

// Module state, not a ref: the shell remounts after a visit to a page outside it.
const shownIds = new Set<string>();

/**
 * `toastWithClose`, at most once per `id` until the page reloads. The page-load
 * notifications can be held again after they have shown (a late region lookup
 * brings up the limited access modal), and must not come back when it closes.
 */
export function toastOncePerPageLoad(
  content: Parameters<typeof toastWithClose>[0],
  options: ToastOptions & { id: string }
) {
  if (shownIds.has(options.id)) return;
  shownIds.add(options.id);
  toastWithClose(content, options);
}
