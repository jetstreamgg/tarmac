import { useCallback, useSyncExternalStore } from 'react';
import {
  hasDismissedLimitedAccess,
  recordLimitedAccessDismissal,
  subscribeToLimitedAccess
} from '../limitedAccessStorage';
import { useGeoConfig } from './useGeoConfig';

/**
 * Whether this browser still owes the user the limited access modal. Due only
 * in a restricted region the lookup verified, so it never shows on the
 * restrictive fallback used when the region is unknown.
 */
export function useLimitedAccessNotice(): {
  isDue: boolean;
  /** True while the region lookup runs, when it isn't known yet whether the modal is due. */
  isUndecided: boolean;
  dismiss: () => void;
} {
  const { config, isLoading, isRegionRestricted, isRegionVerified } = useGeoConfig();
  const countryCode = !isLoading && isRegionRestricted && isRegionVerified ? config?.countryCode : undefined;

  const isDismissed = useSyncExternalStore(
    subscribeToLimitedAccess,
    () => countryCode !== undefined && hasDismissedLimitedAccess(countryCode)
  );
  const dismiss = useCallback(() => {
    if (countryCode) recordLimitedAccessDismissal(countryCode);
  }, [countryCode]);

  return { isDue: countryCode !== undefined && !isDismissed, isUndecided: isLoading, dismiss };
}
