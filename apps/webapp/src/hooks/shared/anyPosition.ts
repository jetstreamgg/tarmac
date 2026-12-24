/**
 * Whether any of several balances is held, where `undefined` means a balance
 * isn't known (still loading, or its read failed). One held balance settles it;
 * otherwise a single unknown leaves the answer unknown, never "no".
 */
export function anyPosition(held: (boolean | undefined)[]): boolean | undefined {
  if (held.includes(true)) return true;
  return held.includes(undefined) ? undefined : false;
}
