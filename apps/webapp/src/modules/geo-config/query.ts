import type { QueryFunctionContext, UseQueryOptions } from '@tanstack/react-query';
import { GeoConfig } from './types';
import { FALLBACK_CONFIG } from './constants';
import { isPrivateDeployment } from '@/lib/isPrivateDeployment';
import { reportError } from '@/modules/sentry/reportError';

/**
 * Fetch + query options for the geo config, in a leaf module so both the React
 * provider and the router's `beforeLoad` guard share one query (and therefore
 * one network request and one cache entry). Deliberately imports no router and
 * no provider tree — route modules pull this in.
 */

// When true, bypass geo-restrictions entirely (for local development or
// Cloudflare Access-gated private deployments like app-private.sky.money)
export const GEO_BYPASS = import.meta.env.VITE_GEO_BYPASS === 'true' || isPrivateDeployment();

// Endpoint URL - use staging for now, will be configured via env var
const GEO_CONFIG_URL = import.meta.env.VITE_GEO_CONFIG_URL || 'https://staging-api.sky.money/geo-config';

export const GEO_CONFIG_QUERY_KEY = ['geo-config'] as const;

/**
 * Time a whole lookup may take, retries and body read included. `AppLoader` and
 * the route guard wait on the first lookup, so this is their worst case.
 */
const LOOKUP_BUDGET_MS = 5000;
/** Pauses before the second and third attempts. */
const RETRY_DELAYS_MS = [500, 1000];

const STALE_TIME_MS = 5 * 60 * 1000;
/** How soon to look again while on FALLBACK_CONFIG, i.e. no region known yet. */
const FALLBACK_RETRY_MS = 60 * 1000;

class GeoConfigHttpError extends Error {
  constructor(readonly statusCode: number) {
    super(`Geo config fetch failed with status ${statusCode}`);
  }
}

// One report per outage: a tab on FALLBACK_CONFIG looks again every minute, and
// would otherwise report every time. Cleared by the next successful lookup.
let outageReported = false;

function reportLookupFailure(error: unknown) {
  if (outageReported) return;
  outageReported = true;
  const context = { module: 'geo-config', flow: 'fetch-config', action: 'fetch' };
  if (error instanceof GeoConfigHttpError) {
    reportError(error, { ...context, type: 'http_error', statusCode: error.statusCode });
  } else {
    reportError(error, { ...context, type: 'request_error' });
  }
}

/** Resolves after `ms`, or as soon as the signal aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timeoutId = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timeoutId);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Looks the region up, retrying quick failures within one time budget. Never
 * rejects: a failed lookup keeps the config an earlier one resolved, so a blip
 * on a background refresh can't restrict a user whose region we know, and falls
 * back to the restrictive FALLBACK_CONFIG only when none ever succeeded. The
 * retries live here rather than in react-query because its retries would each
 * get their own timeout, and a rejected first lookup leaves no config at all.
 */
export async function fetchGeoConfig({
  client,
  queryKey
}: Pick<QueryFunctionContext, 'client' | 'queryKey'>): Promise<GeoConfig> {
  const controller = new AbortController();
  const { signal } = controller;
  const budgetId = setTimeout(() => controller.abort(), LOOKUP_BUDGET_MS);
  let failure: unknown;

  try {
    for (let attempt = 0; !signal.aborted; attempt++) {
      try {
        const res = await fetch(GEO_CONFIG_URL, { signal });
        if (!res.ok) throw new GeoConfigHttpError(res.status);
        const config: GeoConfig = await res.json();
        outageReported = false;
        return config;
      } catch (error) {
        // AbortError (DOMException code 20) is expected and already handled:
        // either the budget ran out on a slow/filtered network, or the user
        // navigated away mid-flight. It's non-actionable noise, so it is never
        // reported (WEBAPP-5M); a genuine failure from an earlier attempt still is.
        if (error instanceof Error && error.name === 'AbortError') break;
        failure = error;
      }
      if (attempt >= RETRY_DELAYS_MS.length) break;
      await pause(RETRY_DELAYS_MS[attempt], signal);
    }
  } finally {
    clearTimeout(budgetId);
  }

  if (failure) reportLookupFailure(failure);
  return client.getQueryData<GeoConfig>(queryKey) ?? FALLBACK_CONFIG;
}

// By identity: fetchGeoConfig returns the constant itself.
const isFallback = (config: GeoConfig | undefined) => config === FALLBACK_CONFIG;

export const geoConfigQueryOptions = {
  queryKey: GEO_CONFIG_QUERY_KEY,
  queryFn: fetchGeoConfig,
  staleTime: query => (isFallback(query.state.data) ? FALLBACK_RETRY_MS : STALE_TIME_MS),
  // Polls only while no region is known, so the user recovers without having to
  // refocus the tab or reload. Navigation never waits on it: the guard reads the cache.
  refetchInterval: query => (isFallback(query.state.data) ? FALLBACK_RETRY_MS : false),
  gcTime: 10 * 60 * 1000 // 10 minutes
} satisfies UseQueryOptions<GeoConfig>;
