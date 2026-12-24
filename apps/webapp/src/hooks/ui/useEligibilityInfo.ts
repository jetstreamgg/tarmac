import { useSyncExternalStore } from 'react';

/**
 * A request for the eligibility modal. A module store, not context: the one
 * modal lives in the layout, its triggers on the product pages and in the
 * footer. It sits here rather than in a module so `components/product` can
 * reach it.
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

/** Opens the eligibility modal once nothing else is in its way. */
export const requestEligibilityInfo = () => set(true);

export const clearEligibilityInfoRequest = () => set(false);

export const useEligibilityInfoRequested = () =>
  useSyncExternalStore(
    subscribe,
    () => requested,
    () => false
  );

/** Props for an "Eligibility" button. Focus returns to it when the modal closes. */
export const eligibilityInfoButtonProps = {
  type: 'button',
  'aria-haspopup': 'dialog',
  onClick: requestEligibilityInfo
} as const;
