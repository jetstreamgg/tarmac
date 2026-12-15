import { QueryClient, QueryObserver, focusManager } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FALLBACK_CONFIG } from './constants';
import type { GeoConfig } from './types';

vi.mock('@/modules/sentry/reportError', () => ({ reportError: vi.fn() }));

const MINUTE = 60_000;

const VERIFIED: GeoConfig = {
  ...FALLBACK_CONFIG,
  version: '1.0.0',
  countryCode: 'AR',
  isRegionRestricted: false,
  modules: {
    ...FALLBACK_CONFIG.modules,
    savings: { enabled: true },
    rewards: { enabled: true },
    expert: { enabled: true },
    vaults: { enabled: true },
    fixed: { enabled: true }
  }
};

const ok = async () => Response.json(VERIFIED);
const serverError = async () => new Response(null, { status: 500 });
const networkError = async () => {
  throw new TypeError('Failed to fetch');
};
/** A request that only ends when its signal aborts it, like the browser's. */
const hang = (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  });

describe('geo config query', () => {
  const fetchMock = vi.fn<typeof fetch>();
  let client: QueryClient;
  let options: (typeof import('./query'))['geoConfigQueryOptions'];
  let reportError: ReturnType<typeof vi.fn>;
  let unsubscribe = () => {};

  /** Mounts the query the way the provider does; returns the current config. */
  const observe = () => {
    const observer = new QueryObserver<GeoConfig>(client, options);
    unsubscribe = observer.subscribe(() => {});
    return () => observer.getCurrentResult().data;
  };
  const refocus = () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    // Fresh module per test: whether an outage was already reported lives there.
    vi.resetModules();
    ({ geoConfigQueryOptions: options } = await import('./query'));
    reportError = vi.mocked((await import('@/modules/sentry/reportError')).reportError);
    reportError.mockClear();
    client = new QueryClient();
    // Subscribes it to focus events, as QueryClientProvider does.
    client.mount();
  });
  afterEach(() => {
    unsubscribe();
    client.unmount();
    client.clear();
    focusManager.setFocused(undefined);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ['a server error', serverError],
    ['a network error', networkError],
    ['a timeout', hang]
  ])('keeps the verified config when a refresh fails with %s', async (_name, failure) => {
    fetchMock.mockImplementation(ok);
    const config = observe();
    await vi.advanceTimersByTimeAsync(0);
    expect(config()).toEqual(VERIFIED);

    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    fetchMock.mockClear();
    fetchMock.mockImplementation(failure);
    refocus();
    await vi.advanceTimersByTimeAsync(5000);

    expect(fetchMock).toHaveBeenCalled();
    expect(client.isFetching()).toBe(0);
    expect(config()).toEqual(VERIFIED);
  });

  it.each([
    ['server errors', serverError],
    ['network errors', networkError],
    ['an unreadable body', async () => new Response('<html>')]
  ])('falls back when no lookup ever succeeded, after three attempts (%s)', async (_name, failure) => {
    fetchMock.mockImplementation(failure);
    const config = observe();
    await vi.advanceTimersByTimeAsync(1500);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(config()?.modules).toMatchObject({
      savings: { enabled: false },
      stake: { enabled: true },
      trade: { enabled: true },
      upgrade: { enabled: true }
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('recovers from a quick failure on the first load without falling back', async () => {
    fetchMock.mockImplementationOnce(serverError).mockImplementation(ok);
    const config = observe();
    await vi.advanceTimersByTimeAsync(499);
    expect(config()).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(config()).toEqual(VERIFIED);
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    ['hangs', hang, hang],
    ['fails and then hangs', serverError, hang]
  ])('falls back within 5 seconds when the endpoint %s', async (_name, first, rest) => {
    fetchMock.mockImplementationOnce(first).mockImplementation(rest);
    const config = observe();
    await vi.advanceTimersByTimeAsync(4999);
    expect(config()).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(config()?.modules.savings.enabled).toBe(false);
  });

  it('counts a body that never finishes against the same 5 seconds', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      const response = new Response();
      response.json = () => hang(url, init);
      return response;
    });
    const config = observe();
    await vi.advanceTimersByTimeAsync(5000);

    expect(config()?.modules.savings.enabled).toBe(false);
  });

  it('adds no wait to navigations after the first on a broken endpoint', async () => {
    fetchMock.mockImplementation(serverError);
    const first = client.ensureQueryData(options);
    await vi.advanceTimersByTimeAsync(1500);
    await first;
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    // Resolves with no timer advanced, stale or not.
    expect((await client.ensureQueryData(options)).modules.stake.enabled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('looks again every minute while on the fallback, then stops once the region is known', async () => {
    fetchMock.mockImplementation(serverError);
    const config = observe();
    await vi.advanceTimersByTimeAsync(1500);
    expect(config()?.modules.savings.enabled).toBe(false);

    fetchMock.mockImplementation(ok);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(config()).toEqual(VERIFIED);

    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports an outage once, with the status, until a lookup succeeds again', async () => {
    fetchMock.mockImplementation(serverError);
    observe();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0][1]).toMatchObject({ type: 'http_error', statusCode: 500 });

    fetchMock.mockImplementation(ok);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    fetchMock.mockImplementation(networkError);
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    refocus();
    await vi.advanceTimersByTimeAsync(1500);

    expect(reportError).toHaveBeenCalledTimes(2);
    expect(reportError.mock.calls[1][1]).toMatchObject({ type: 'request_error' });
  });

  it('does not report a lookup that only timed out, but reports a failure before the timeout', async () => {
    fetchMock.mockImplementation(hang);
    observe();
    await vi.advanceTimersByTimeAsync(5000);
    expect(reportError).not.toHaveBeenCalled();

    fetchMock.mockImplementationOnce(serverError);
    await vi.advanceTimersByTimeAsync(MINUTE + 5000);
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
