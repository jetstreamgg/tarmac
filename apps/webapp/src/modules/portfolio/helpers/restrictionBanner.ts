import type { SupplyAccess } from '../hooks/useSupplyAccess';
import type { SuppliedPosition } from './suppliedView';

/**
 * Which banner a restricted user gets; `loading` holds its place until that is
 * known. `withdraw-only-unlisted` is for a holder whose position has no card
 * here: an ended farm, or a balance without a USD value.
 */
export type RestrictionBannerState =
  'withdraw-only' | 'withdraw-only-unlisted' | 'view-only' | 'loading' | 'none';

export function restrictionBannerState({
  positions,
  hasPosition,
  supplyAccessFor,
  earnAccess,
  isLoading,
  isPositionsLoading
}: {
  positions: SuppliedPosition[];
  /** From `useEarnMarketplace`: undefined while unknown, which is never "no position". */
  hasPosition: boolean | undefined;
  supplyAccessFor: (intent: SuppliedPosition['intent']) => SupplyAccess;
  earnAccess: SupplyAccess;
  /** Any marketplace row is loading, so the position cards are placeholders. */
  isLoading: boolean;
  isPositionsLoading: boolean;
}): RestrictionBannerState {
  // Any size counts, dust included: each of these positions has a card to withdraw from.
  if (positions.some(position => supplyAccessFor(position.intent) === 'restricted')) return 'withdraw-only';
  if (earnAccess !== 'restricted') return 'none';
  if (hasPosition === undefined) return isPositionsLoading ? 'loading' : 'none';
  if (!hasPosition) return 'view-only';
  return isLoading ? 'loading' : 'withdraw-only-unlisted';
}
