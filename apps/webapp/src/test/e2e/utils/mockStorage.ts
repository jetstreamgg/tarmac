/** Set by a device test when the next load must keep pending bridges. Safari cannot install Chrome's init script. */
export const KEEP_PENDING_BRIDGES_KEY = '__keepPendingBridges';

/** Set by a device test when a reload must keep the limited-access dismissal, as a real wallet would. */
export const KEEP_LIMITED_ACCESS_KEY = '__keepLimitedAccess';

const LIMITED_ACCESS_PREFIX = 'sky.limitedAccessDismissed';

/** Milliseconds the next load's `Date` runs ahead. Empty means real time. */
export const PAGE_CLOCK_OFFSET_KEY = '__pageClockOffset';

const PENDING_BRIDGE_PREFIX = 'bridgePending:v1:';
/** A CCTP swap the app kept. A Safe reload must still see that none was written. */
const CCTP_SWAP_PREFIX = 'bridgeCctpSwap:v1:';
/** A signature or a sale the page was still waiting on. A reload keeps both. */
const SEND_INTENT_PREFIX = 'bridgeSendIntent:';
const SALE_INTENT_KEY = 'bridgeSaleIntent:v1';

/** The device Safe host and its queue. A reload keeps it; the next test removes it. */
export const MOCK_SAFE_STORAGE_KEY = '__mockSafe';

/**
 * Mock builds wipe localStorage on load. With the keep flag set, pending-bridge
 * keys and kept CCTP swaps stay, which is what a reload does for a real wallet.
 */
export function clearMockLocalStorage() {
  let keepPending: boolean;
  let keepLimitedAccess: boolean;
  try {
    keepPending = window.sessionStorage.getItem(KEEP_PENDING_BRIDGES_KEY) === '1';
    keepLimitedAccess = window.sessionStorage.getItem(KEEP_LIMITED_ACCESS_KEY) === '1';
  } catch {
    keepPending = false;
    keepLimitedAccess = false;
  }
  if (!keepPending && !keepLimitedAccess) {
    window.localStorage.clear();
    return;
  }
  for (const key of Object.keys(window.localStorage)) {
    if (
      keepPending &&
      (key.startsWith(PENDING_BRIDGE_PREFIX) ||
        key.startsWith(CCTP_SWAP_PREFIX) ||
        key.startsWith(SEND_INTENT_PREFIX) ||
        key === SALE_INTENT_KEY)
    )
      continue;
    if (keepLimitedAccess && key.startsWith(LIMITED_ACCESS_PREFIX)) continue;
    window.localStorage.removeItem(key);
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
