import type { ModuleId } from '../types';
import { useGeoConfig } from './useGeoConfig';

/**
 * What the user's region lets them do with a product:
 * - `loading`: the region isn't known yet. Supply stays blocked, but nothing
 *   should claim a restriction.
 * - `full`: no restriction.
 * - `withdraw-only`: no new supply; the user holds a position and can exit it.
 * - `view-only`: no new supply, and no position to exit.
 * - `connect-wallet`: no new supply, and no wallet to tell whether there is a
 *   position to exit. Only product pages tell this apart (`usePositionAccess`).
 */
export type ProductAccess = 'loading' | 'full' | 'withdraw-only' | 'view-only' | 'connect-wallet';

/** The states that badge the page title. */
export const isRestrictedAccess = (access: ProductAccess) =>
  access === 'withdraw-only' || access === 'view-only';

/** The supply card has no Supply to offer, and says why instead. */
export const isSupplyCardViewOnly = (access: ProductAccess) =>
  access === 'view-only' || access === 'connect-wallet';

/**
 * The one place that turns the geo config into a product state. The config's
 * `modules.<id>.enabled === false` means "no new supply"; which restricted state
 * applies depends on the position, so the caller supplies that.
 */
export function useProductAccess(moduleId: ModuleId, hasPosition: boolean): ProductAccess {
  const { isLoading, isModuleEnabled } = useGeoConfig();

  if (isLoading) return 'loading';
  if (isModuleEnabled(moduleId)) return 'full';
  return hasPosition ? 'withdraw-only' : 'view-only';
}
