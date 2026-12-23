import { useCallback } from 'react';
import { Intent } from '@/lib/enums';
// The leaf modules, not the barrel: that re-exports the provider, which pulls in the router.
import { geoModuleForIntent } from '@/modules/geo-config/moduleForIntent';
import { useGeoConfig } from '@/modules/geo-config/hooks/useGeoConfig';

/** `loading` until the region is known: claim neither an open nor a restricted product. */
export type SupplyAccess = 'loading' | 'open' | 'restricted';

const EARN_INTENTS = [
  Intent.SAVINGS_INTENT,
  Intent.REWARDS_INTENT,
  Intent.EXPERT_INTENT,
  Intent.VAULTS_INTENT,
  Intent.FIXED_INTENT
];

/**
 * Whether the user's region may supply, for the Portfolio's lists: they can't
 * call `useProductAccess` per row. `earnAccess` is `restricted` only when no
 * Earn product takes a supply.
 */
export function useSupplyAccess(): {
  supplyAccessFor: (intent: Intent) => SupplyAccess;
  earnAccess: SupplyAccess;
} {
  const { isLoading, isModuleEnabled } = useGeoConfig();

  const supplyAccessFor = useCallback(
    (intent: Intent): SupplyAccess => {
      const moduleId = geoModuleForIntent(intent);
      if (!moduleId) return 'open';
      if (isLoading) return 'loading';
      return isModuleEnabled(moduleId) ? 'open' : 'restricted';
    },
    [isLoading, isModuleEnabled]
  );

  const earnAccess = isLoading
    ? 'loading'
    : EARN_INTENTS.every(intent => supplyAccessFor(intent) === 'restricted')
      ? 'restricted'
      : 'open';

  return { supplyAccessFor, earnAccess };
}
