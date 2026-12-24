import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';

/**
 * Which modals are on screen, so one that opens on its own can wait its turn
 * instead of stacking on another. Every Dialog and Sheet content renders an
 * `OpenModalMarker`; it is mounted from the moment the modal opens until its
 * exit animation ends.
 */
const openModals = new Set<symbol>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const UntrackedModalContext = createContext(false);

/** Wraps a modal that asks `useIsAnotherModalOpen`, so it doesn't count itself. */
export const UntrackedModal = ({ children }: { children: React.ReactNode }) => (
  <UntrackedModalContext.Provider value>{children}</UntrackedModalContext.Provider>
);

/** Render inside a modal's content, which exists only while the modal is on screen. */
export function OpenModalMarker() {
  const untracked = useContext(UntrackedModalContext);
  useEffect(() => {
    if (untracked) return;
    const token = Symbol('modal');
    openModals.add(token);
    notify();
    return () => {
      openModals.delete(token);
      notify();
    };
  }, [untracked]);
  return null;
}

/** Whether any tracked modal, sheet or drawer is on screen, exit animation included. */
export function useIsAnotherModalOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => openModals.size > 0,
    () => false
  );
}
