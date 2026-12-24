import { useEffect, useRef } from 'react';
import { Trans } from '@lingui/react/macro';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Held slot for a product page's position/supply card while the position read
 * resolves — deciding between the two cards on an unresolved balance flashes
 * the "start supplying" pitch at users who already hold a position.
 */
export function PositionCardSkeleton({ testId = 'position-card-skeleton' }: { testId?: string }) {
  return <Skeleton className="h-72 w-full rounded-2xl" data-testid={testId} />;
}

/** How often a failed position read is tried again while its error card shows. */
export const POSITION_RETRY_MS = 12_000;

/**
 * Failed-state stand-in for the same slot: the position read errored, so the
 * skeleton would otherwise pulse forever. Same copy convention as the
 * transactions table's error state.
 *
 * The reads' own retries have run out by the time this shows, and nothing else
 * would ask again short of a reload. So while the card is up it calls `onRetry`
 * (the card's refetch) at a slow, fixed pace; the first read that succeeds
 * replaces the card, which ends the retries. A hidden tab waits, and retries as
 * soon as it is shown again.
 *
 * Some cards keep this card up while the retry is in flight (their read keeps
 * its last data); others go back to their skeleton (a query with no data returns
 * to pending) and remount this card, and with it the next retry, if it failed.
 * A refetch cancels the one before it, so when `onRetry` returns its promise a
 * tick is skipped while that retry is still in flight: a slow read is left to
 * finish instead of being restarted every round.
 */
export function PositionCardError({
  onRetry,
  testId = 'position-card-error'
}: {
  onRetry: () => unknown;
  testId?: string;
}) {
  const retry = useRef(onRetry);
  useEffect(() => {
    retry.current = onRetry;
  }, [onRetry]);

  useEffect(() => {
    let inFlight = false;
    const retryIfVisible = () => {
      if (document.hidden || inFlight) return;
      const pending = retry.current();
      if (pending instanceof Promise) {
        inFlight = true;
        const done = () => {
          inFlight = false;
        };
        pending.then(done, done);
      }
    };
    const interval = setInterval(retryIfVisible, POSITION_RETRY_MS);
    document.addEventListener('visibilitychange', retryIfVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', retryIfVisible);
    };
  }, []);

  return (
    <div
      className="bg-bgSecondary text-fgSecondary font-graphik flex h-72 w-full items-center justify-center rounded-2xl p-5 text-center text-sm"
      data-testid={testId}
    >
      <Trans>Unable to load your position, please try again later.</Trans>
    </div>
  );
}
