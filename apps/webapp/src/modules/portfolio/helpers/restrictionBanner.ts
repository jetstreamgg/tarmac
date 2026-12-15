import type { EarnProductRow } from '@/hooks';
import type { SupplyAccess } from '../hooks/useSupplyAccess';
import type { SuppliedPosition } from './suppliedView';

/** Which banner a restricted user gets; `loading` holds its place until the positions are read. */
export type RestrictionBannerState = 'withdraw-only' | 'view-only' | 'loading' | 'none';

export function restrictionBannerState({
  positions,
  rows,
  supplyAccessFor,
  earnAccess,
  isPositionsLoading,
  isPositionsError
}: {
  positions: SuppliedPosition[];
  rows: Pick<EarnProductRow, 'position'>[];
  supplyAccessFor: (intent: SuppliedPosition['intent']) => SupplyAccess;
  earnAccess: SupplyAccess;
  isPositionsLoading: boolean;
  isPositionsError: boolean;
}): RestrictionBannerState {
  // Any size counts, dust included: each of these positions has a card to withdraw from.
  if (positions.some(position => supplyAccessFor(position.intent) === 'restricted')) return 'withdraw-only';
  if (earnAccess !== 'restricted') return 'none';
  if (isPositionsLoading) return 'loading';
  // A failed read is not an empty wallet: never tell a holder it is view only.
  if (isPositionsError || rows.some(row => row.position === undefined)) return 'none';
  return 'view-only';
}
