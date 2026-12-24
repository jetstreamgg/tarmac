import { useSyncExternalStore } from 'react';

/**
 * A "Learn more" asking for the limited access modal. A module store, not
 * context: the one modal lives in the layout, its triggers anywhere, the wallet
 * drawer's portal included.
 */
let requested = false;
const listeners = new Set<() => void>();

const set = (next: boolean) => {
  if (requested === next) return;
  requested = next;
  listeners.forEach(listener => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Opens the limited access modal once nothing else is in its way. */
export const requestLimitedAccessInfo = () => set(true);

export const clearLimitedAccessInfoRequest = () => set(false);

export const useLimitedAccessInfoRequested = () =>
  useSyncExternalStore(
    subscribe,
    () => requested,
    () => false
  );

/**
 * Props for a restriction's "Learn more" button: it opens the limited access
 * modal in place (a docs page may replace it later). Focus returns to the
 * button when the modal closes.
 */
export const limitedAccessLearnMoreProps = {
  type: 'button',
  'aria-haspopup': 'dialog',
  onClick: requestLimitedAccessInfo
} as const;
