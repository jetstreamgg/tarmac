import { reportError } from '@/modules/sentry/reportError';
import { notAvailable, type EarningsSourceId } from './types';

const FAILED = notAvailable('reconciliation-failed');

/** Fallback for a source whose calculation threw: both figures degrade together. */
export const FAILED_EARNINGS = { totalEarned: FAILED, earnedThisMonth: FAILED };
/** Fallback for a calculation that yields a single figure. */
export const FAILED_FIGURE = FAILED;

/** One report per source and message per session: the caller recomputes on every query update. */
const reported = new Set<string>();

/** Test-only: forget what was reported, so one test's failures can't mute the next one's. */
export function resetReportedEarningsFailures(): void {
  reported.clear();
}

/**
 * Runs one source's earnings calculation so a throw (a provider changing its
 * payload shape under us) degrades that source alone instead of taking down
 * every page that renders earnings (APP-687). The error still reaches Sentry,
 * tagged with the source it came from.
 */
export function guardEarnings<T>(sourceId: EarningsSourceId, compute: () => T, fallback: T): T {
  try {
    return compute();
  } catch (error) {
    const key = `${sourceId}:${error instanceof Error ? error.message : String(error)}`;
    if (!reported.has(key)) {
      reported.add(key);
      reportError(error, { module: 'portfolio', flow: 'earnings', action: sourceId });
    }
    return fallback;
  }
}
