import { useSyncExternalStore } from 'react';

// Sonner collapses every toast but the newest into a pile, and its `expand`
// switch is toaster-wide. A caller that needs two toasts read side by side
// holds the stack open for as long as both are up; with no hold the stack
// piles as before.
let holds = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

/** Keep the toast stack expanded until the returned release is called. */
export function holdToastsExpanded(): () => void {
  holds += 1;
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    notify();
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useToastsExpanded(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => holds > 0,
    () => false
  );
}
