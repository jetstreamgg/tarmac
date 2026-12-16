import type { ModuleId } from '../types';
import { useGeoConfig } from './useGeoConfig';

/**
 * What the user's region lets them do with a product:
 * - `loading`: the region isn't known yet. Supply stays blocked, but nothing
 *   should claim a restriction.
 * - `full`: no restriction.
 * - `withdraw-only`: no new supply; the user holds a position and can exit it.
 * - `view-only`: no new supply, and no position (or no wallet) to exit.
 */
export type ProductAccess = 'loading' | 'full' | 'withdraw-only' | 'view-only';

export const isRestrictedAccess = (access: ProductAccess) =>
  access === 'withdraw-only' || access === 'view-only';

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
