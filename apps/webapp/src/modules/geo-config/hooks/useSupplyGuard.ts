import { useCallback, useLayoutEffect, useRef } from 'react';
import type { ModuleId } from '../types';
import { useProductAccess } from './useProductAccess';

/**
 * Launch-time supply check for the product modal hooks: returns a stable
 * function that answers whether a supply may open right now. False when the
 * product is restricted and while the region is still loading.
 *
 * It reads the latest access rather than closing over the render's value: a
 * Supply click made while disconnected keeps its callback until the wallet
 * connects (ConnectThenActContext), and the region can resolve or change in
 * between.
 */
export function useSupplyGuard(moduleId: ModuleId): () => boolean {
  // Whether supply is allowed doesn't depend on the position.
  const access = useProductAccess(moduleId, false);
  const accessRef = useRef(access);
  useLayoutEffect(() => {
    accessRef.current = access;
  }, [access]);

  return useCallback(() => accessRef.current === 'full', []);
}
