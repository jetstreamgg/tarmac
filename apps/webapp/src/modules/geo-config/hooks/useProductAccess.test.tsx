import { i18n } from '@lingui/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeoConfig, ModuleId } from '../types';

i18n.load('en', {});
i18n.activate('en');

const h = vi.hoisted(() => ({ bypass: false }));

// The provider and the fetch are real: the states below are what a given
// `/geo-config` response means for the user. Only the bypass flag, an env
// constant, is switched by hand.
vi.mock('../query', async importOriginal => {
  const actual = await importOriginal<typeof import('../query')>();
  return {
    ...actual,
    get GEO_BYPASS() {
      return h.bypass;
    }
  };
});
vi.mock('@/pages/router', () => ({
  router: { history: { location: { search: '' }, subscribe: () => () => {} } }
}));
vi.mock('@/modules/sentry/reportError', () => ({ reportError: vi.fn() }));

import { GeoConfigProvider } from '../context/GeoConfigProvider';
import { useJurisdictionLabel } from './useJurisdictionLabel';
import { useProductAccess } from './useProductAccess';

const EARN_MODULES: ModuleId[] = ['savings', 'rewards', 'expert', 'vaults', 'fixed'];
const OPEN_MODULES: ModuleId[] = ['trade', 'upgrade', 'stake'];

const config = (countryCode: string, restricted: ModuleId[]): GeoConfig => ({
  version: '1.0.0',
  countryCode,
  generatedAt: '2026-01-01T00:00:00Z',
  cacheTtl: 300,
  isRegionRestricted: restricted.length > 0,
  modules: Object.fromEntries(
    [...EARN_MODULES, ...OPEN_MODULES].map(id => [id, { enabled: !restricted.includes(id) }])
  ) as GeoConfig['modules'],
  isCookiesBannerRequired: false
});

const respondWith = (body: GeoConfig) => vi.mocked(fetch).mockImplementation(async () => Response.json(body));

const renderAccess = (moduleId: ModuleId, hasPosition: boolean) => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <GeoConfigProvider>{children}</GeoConfigProvider>
    </QueryClientProvider>
  );
  const { result } = renderHook(
    () => ({ access: useProductAccess(moduleId, hasPosition), jurisdiction: useJurisdictionLabel() }),
    { wrapper }
  );
  return result;
};

describe('useProductAccess and useJurisdictionLabel', () => {
  beforeEach(() => {
    h.bypass = false;
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('is loading, and names no country, until the region is known', () => {
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}));
    const result = renderAccess('savings', true);

    expect(result.current).toEqual({ access: 'loading', jurisdiction: 'your jurisdiction' });
  });

  it.each([true, false])('gives full access where the product is enabled (position: %s)', async position => {
    respondWith(config('AR', []));
    const result = renderAccess('savings', position);

    await waitFor(() => expect(result.current.access).toBe('full'));
  });

  it.each(EARN_MODULES)('restricts %s to withdraw-only or view-only, by position', async moduleId => {
    respondWith(config('US', EARN_MODULES));
    const holder = renderAccess(moduleId, true);
    const visitor = renderAccess(moduleId, false);

    await waitFor(() => expect(holder.current.access).toBe('withdraw-only'));
    await waitFor(() => expect(visitor.current.access).toBe('view-only'));
  });

  it.each(['US', 'GB'])('names the verified country (%s)', async country => {
    respondWith(config(country, EARN_MODULES));
    const result = renderAccess('savings', false);

    await waitFor(() =>
      expect(result.current.jurisdiction).toBe(`your jurisdiction (identified as ${country})`)
    );
  });

  it('omits the country when the API could not resolve one', async () => {
    respondWith(config('XX', EARN_MODULES));
    const result = renderAccess('savings', false);

    await waitFor(() => expect(result.current.access).toBe('view-only'));
    expect(result.current.jurisdiction).toBe('your jurisdiction');
  });

  it.each(EARN_MODULES)('restricts %s without naming a country when the lookup fails', async moduleId => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 500 }));
    const result = renderAccess(moduleId, true);

    await waitFor(() => expect(result.current.access).toBe('withdraw-only'));
    expect(result.current.jurisdiction).toBe('your jurisdiction');
  });

  it.each(OPEN_MODULES)('keeps %s open when the lookup fails', async moduleId => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 500 }));
    const result = renderAccess(moduleId, false);

    await waitFor(() => expect(result.current.access).toBe('full'));
  });

  it('gives full access under GEO_BYPASS without asking for the region', () => {
    h.bypass = true;
    const result = renderAccess('savings', false);

    expect(result.current).toEqual({ access: 'full', jurisdiction: 'your jurisdiction' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
