/** Query overrides the device browser can apply. Playwright fulfills geo-config instead. */
export type RegionMode = 'us' | 'unverified' | 'full';

export const REGION_QUERY: Record<RegionMode, string> = {
  us: 'geo_mode=restricted&geo_country=US',
  unverified: 'geo_mode=restricted&geo_country=XX',
  full: 'geo_mode=full'
};

export const CONSENT_VALUE = JSON.stringify({ posthog: false, google_analytics: false });

export function withRegion(path: string, mode: RegionMode): string {
  const url = new URL(path, 'http://internal');
  const region = new URLSearchParams(REGION_QUERY[mode]);
  region.forEach((value, key) => url.searchParams.set(key, value));
  if (!url.searchParams.has('sky_consent')) url.searchParams.set('sky_consent', CONSENT_VALUE);
  return `${url.pathname}${url.search}`;
}
