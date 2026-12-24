/**
 * Intercept the geo-config fetch. Every test page gets the unrestricted config
 * by default: without it, tests depend on staging-api reachability from the
 * test browser, and when the fetch fails the app falls back to a restrictive
 * config (every Earn product disabled), which silently turns every product page
 * view only or withdraw only.
 *
 * A spec about a restricted region calls `restrictRegion(page)` before its
 * first navigation.
 */
import { type Page, type Route } from '@playwright/test';
import type { GeoConfig } from '@/modules/geo-config/types';

const GEO_CONFIG_ROUTE = '**/geo-config';

const UNRESTRICTED: GeoConfig = {
  version: '1.0.0',
  countryCode: 'XX',
  generatedAt: '2026-01-01T00:00:00.000Z',
  cacheTtl: 300,
  isRegionRestricted: false,
  // Keep the banner flag as the fallback config sets it so existing
  // cookie-consent expectations in the suite are unchanged.
  isCookiesBannerRequired: true,
  modules: {
    savings: { enabled: true },
    rewards: { enabled: true },
    expert: { enabled: true },
    trade: { enabled: true },
    upgrade: { enabled: true },
    stake: { enabled: true },
    vaults: { enabled: true },
    fixed: { enabled: true }
  }
};

/** A verified US visitor: no supply to the five Earn products, everything else open. */
const RESTRICTED: GeoConfig = {
  ...UNRESTRICTED,
  countryCode: 'US',
  isRegionRestricted: true,
  modules: {
    ...UNRESTRICTED.modules,
    savings: { enabled: false },
    rewards: { enabled: false },
    expert: { enabled: false },
    vaults: { enabled: false },
    fixed: { enabled: false }
  }
};

const serve = (config: GeoConfig) => (route: Route) =>
  route.fulfill({
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*'
    },
    contentType: 'application/json',
    body: JSON.stringify(config)
  });

export const mockGeoConfig = serve(UNRESTRICTED);

/** Puts this page in a restricted region. Takes precedence over the fixture's unrestricted default. */
export const restrictRegion = (page: Page) => page.route(GEO_CONFIG_ROUTE, serve(RESTRICTED));
