import { useConnection } from 'wagmi';
import type { ModuleId } from '../types';
import { useProductAccess, type ProductAccess } from './useProductAccess';

/**
 * `useProductAccess` for a product page, where the position is still being read.
 * Pass `undefined` until the user's own balance is known: several position hooks
 * fall back to `0n` while it loads or after it fails, which would show "View
 * only" to someone who can withdraw. A restricted product stays `loading` then,
 * and while a saved wallet connection is being restored. With no wallet it is
 * `connect-wallet`: whoever is looking may hold a position.
 */
export function usePositionAccess(moduleId: ModuleId, hasPosition: boolean | undefined): ProductAccess {
  const { isConnected, status } = useConnection();
  const access = useProductAccess(moduleId, hasPosition ?? false);

  if (access !== 'view-only') return access;
  if (!isConnected) return status === 'reconnecting' ? 'loading' : 'connect-wallet';
  return hasPosition === undefined ? 'loading' : access;
}
