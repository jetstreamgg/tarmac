/** Set by a device test when the next load must keep pending bridges. Safari cannot install Chrome's init script. */
export const KEEP_PENDING_BRIDGES_KEY = '__keepPendingBridges';

/** Milliseconds the next load's `Date` runs ahead. Empty means real time. */
export const PAGE_CLOCK_OFFSET_KEY = '__pageClockOffset';

const PENDING_BRIDGE_PREFIX = 'bridgePending:v1:';

/**
 * Mock builds wipe localStorage on load. With the keep flag set, pending-bridge
 * keys stay, which is what a reload does for a real wallet.
 */
export function clearMockLocalStorage() {
  let keepPending: boolean;
  try {
    keepPending = window.sessionStorage.getItem(KEEP_PENDING_BRIDGES_KEY) === '1';
  } catch {
    keepPending = false;
  }
  if (!keepPending) {
    window.localStorage.clear();
    return;
  }
  for (const key of Object.keys(window.localStorage)) {
    if (!key.startsWith(PENDING_BRIDGE_PREFIX)) window.localStorage.removeItem(key);
  }
}

/** Shifts `Date` when a device test asked for it and no init script already did. */
export function applyMockPageClock() {
  const page = window as { __pageClockInstalled?: boolean };
  if (page.__pageClockInstalled) return;
  let offset = 0;
  try {
    offset = Number(window.sessionStorage.getItem(PAGE_CLOCK_OFFSET_KEY) || '0');
  } catch {
    return;
  }
  if (!Number.isFinite(offset) || offset === 0) return;
  const RealDate = Date;
  class ShiftedDate extends RealDate {
    constructor(...args: ConstructorParameters<typeof Date> | []) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as ConstructorParameters<typeof Date>));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  Object.assign(ShiftedDate, { parse: RealDate.parse, UTC: RealDate.UTC });
  (globalThis as { Date: DateConstructor }).Date = ShiftedDate as DateConstructor;
  page.__pageClockInstalled = true;
}
