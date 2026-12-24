/**
 * Remembers, per country, that this browser has dismissed the limited access
 * modal. Keyed by country because the notice is about a place: someone who
 * dismissed it in one restricted country still needs it in the next.
 */

const STORAGE_PREFIX = 'sky.limitedAccessDismissed';

const limitedAccessKey = (countryCode: string) => `${STORAGE_PREFIX}:${countryCode}`;

/**
 * Holds the flag for this page's lifetime when it can't be persisted: some
 * browsers throw on any `localStorage` access, others only on writes. Without
 * it the modal could never be closed there. Same approach as
 * `termsAcceptanceStorage.ts`; those users see the modal again on reload.
 */
const sessionFlags = new Set<string>();

const listeners = new Set<() => void>();

export function hasDismissedLimitedAccess(countryCode: string): boolean {
  const key = limitedAccessKey(countryCode);
  try {
    if (localStorage.getItem(key) === 'true') return true;
  } catch {
    // Storage blocked: the session copy is the only record there is.
  }
  return sessionFlags.has(key);
}

export function recordLimitedAccessDismissal(countryCode: string): void {
  const key = limitedAccessKey(countryCode);
  try {
    localStorage.setItem(key, 'true');
    // Trust the read-back, not the write.
    if (localStorage.getItem(key) !== 'true') sessionFlags.add(key);
  } catch {
    sessionFlags.add(key);
  }
  listeners.forEach(listener => listener());
}

/** For `useSyncExternalStore`. Also fires when another tab records a dismissal. */
export function subscribeToLimitedAccess(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}
