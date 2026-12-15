/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { useMultipleRewardsChartInfo } from './useMultipleRewardsChartInfo';
import { useRewardsChartInfo } from './useRewardsChartInfo';
import { useUserRewardsBalance } from './useUserRewardsBalance';

const SPK_FARM = '0x173e314c7635b45322cd8cb14f44b312e079f3af';
const CHRONICLE_FARM = '0x10ab606b067c9c461d8893c47c7512472e19e2ce';
const STAKING_USDS_FARM = '0x38e4254bd82ed5ee97cd1c4278faae748d998865';
const STAKING_SKY_FARM = '0xb44c2fb4181d7cb06bdff34a46fdfe4a259b40fc';
const DEPRECATED_STAKING_SPK_FARM = '0x99cbc0e4e6427f6939536ed24d1275b95ff77404';
const WALLET = '0x07f56a3a9868e38eafe7c82a28b7dc51106d138a';

const farmRow = (address: string, rate: string | null) => ({
  address,
  date: '2026-12-10',
  rate,
  total_supply: '100',
  total_farmed: '5',
  unique_suppliers: 361
});
const stakingRow = (address: string, rate: string) => ({
  address,
  date: '2026-12-10',
  rate,
  total_staking: '200'
});

const ok = (data: unknown) => ({ data, status: 200, success: true });
const failed = (status: number) => ({ data: null, status, success: false });

let respond: (url: string) => unknown;
let requests: string[];

beforeEach(() => {
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL | string) => {
      requests.push(String(url));
      const body = await respond(String(url));
      return { ok: true, json: async () => body };
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

function makeWrapper(queries: object = { retry: false }) {
  const client = new QueryClient({ defaultOptions: { queries } });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const bothEndpoints = (url: string) =>
  url.includes('/staking/farms/')
    ? ok([stakingRow(STAKING_USDS_FARM, '0.1097'), stakingRow(STAKING_SKY_FARM, '0.08')])
    : ok([farmRow(SPK_FARM, '0.0508'), farmRow(CHRONICLE_FARM, null)]);

describe('useMultipleRewardsChartInfo', () => {
  it('aligns each series to the address asked for, empty for a farm the endpoint does not list', async () => {
    respond = bothEndpoints;
    const { result } = renderHook(
      () =>
        useMultipleRewardsChartInfo({
          rewardContractAddresses: [
            STAKING_SKY_FARM.toUpperCase().replace('0X', '0x'),
            DEPRECATED_STAKING_SPK_FARM,
            STAKING_USDS_FARM
          ],
          kind: 'staking'
        }),
      { wrapper: makeWrapper() }
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.map(series => series[0]?.rate)).toEqual(['0.08', undefined, '0.1097']);
    expect(result.current.data?.[1]).toEqual([]);
  });

  it('shares one request between callers asking for different farms, and later ones', async () => {
    respond = bothEndpoints;
    const wrapper = makeWrapper();
    const render = (rewardContractAddresses: string[]) =>
      renderHook(() => useMultipleRewardsChartInfo({ rewardContractAddresses, kind: 'staking' }), {
        wrapper
      });
    const all = render([STAKING_USDS_FARM, STAKING_SKY_FARM]);
    const one = render([STAKING_SKY_FARM]);
    await waitFor(() => expect(one.result.current.data?.[0][0].rate).toBe('0.08'));
    expect(all.result.current.data).toHaveLength(2);

    const later = render([STAKING_USDS_FARM]);
    expect(later.result.current.data?.[0][0].rate).toBe('0.1097');
    expect(requests).toEqual(['https://sky.data.blockanalitica.com/v1/staking/farms/historic/?days_ago=99']);
  });

  it('hands a caller with no farms nothing, even with the shared entry filled', async () => {
    respond = bothEndpoints;
    const { result, rerender } = renderHook(
      ({ farms }) => useMultipleRewardsChartInfo({ rewardContractAddresses: farms, kind: 'staking' }),
      { initialProps: { farms: [STAKING_USDS_FARM] }, wrapper: makeWrapper() }
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    rerender({ farms: [] });
    expect(result.current).toMatchObject({ data: undefined, isLoading: false, dataSources: [] });
  });

  it('reports a failed endpoint, and leaves the farms of the other kind alone', async () => {
    respond = url => (url.includes('/staking/farms/') ? bothEndpoints(url) : failed(500));
    const wrapper = makeWrapper();
    const rewards = renderHook(
      () => useMultipleRewardsChartInfo({ rewardContractAddresses: [SPK_FARM], kind: 'rewards' }),
      { wrapper }
    );
    const staking = renderHook(
      () => useMultipleRewardsChartInfo({ rewardContractAddresses: [STAKING_USDS_FARM], kind: 'staking' }),
      { wrapper }
    );
    await waitFor(() => expect(rewards.result.current.error).toBeInstanceOf(Error));
    expect(rewards.result.current.data).toBeUndefined();
    await waitFor(() => expect(staking.result.current.data?.[0][0].rate).toBe('0.1097'));
    expect(staking.result.current.error).toBeNull();
  });

  it('retries a request that fails once', async () => {
    respond = url => (requests.length === 1 ? failed(500) : bothEndpoints(url));
    const { result } = renderHook(
      () => useMultipleRewardsChartInfo({ rewardContractAddresses: [SPK_FARM], kind: 'rewards' }),
      { wrapper: makeWrapper({ retry: 1, retryDelay: 0 }) }
    );
    await waitFor(() => expect(result.current.data?.[0][0].rate).toBe('0.0508'));
    expect(requests).toHaveLength(2);
    expect(result.current.error).toBeNull();
  });

  it('keeps the series, with no error, when a later refetch fails', async () => {
    respond = bothEndpoints;
    const { result } = renderHook(
      () => useMultipleRewardsChartInfo({ rewardContractAddresses: [SPK_FARM], kind: 'rewards' }),
      { wrapper: makeWrapper() }
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    respond = () => failed(500);
    await act(async () => {
      await result.current.mutate();
    });
    expect(requests).toHaveLength(2);
    expect(result.current.data?.[0][0].rate).toBe('0.0508');
    expect(result.current.error).toBeNull();
  });
});

describe('useRewardsChartInfo', () => {
  const render = () =>
    renderHook(({ farm, limit }) => useRewardsChartInfo({ rewardContractAddress: farm, limit }), {
      initialProps: { farm: SPK_FARM, limit: 8 },
      wrapper: makeWrapper()
    });

  // APP-407: the chart parses placeholder data with the range it belongs to.
  it('flags the previous range as placeholder while a new timeframe loads', async () => {
    let release = () => {};
    respond = url =>
      url.endsWith('days_ago=7')
        ? ok([farmRow(SPK_FARM, '0.07')])
        : new Promise(resolve => {
            release = () => resolve(ok([farmRow(SPK_FARM, '0.31')]));
          });
    const { result, rerender } = render();
    await waitFor(() => expect(result.current.data?.[0].rate).toBe('0.07'));

    rerender({ farm: SPK_FARM, limit: 32 });
    expect(result.current).toMatchObject({ isLoading: false, isPlaceholderData: true });
    expect(result.current.data?.[0].rate).toBe('0.07');

    await waitFor(() => expect(requests).toHaveLength(2));
    release();
    await waitFor(() => expect(result.current.data?.[0].rate).toBe('0.31'));
    expect(result.current.isPlaceholderData).toBe(false);
  });

  it('does not carry one farm over to another', async () => {
    respond = () => ok([farmRow(SPK_FARM, '0.07')]);
    const { result, rerender } = render();
    await waitFor(() => expect(result.current.data).toBeDefined());
    rerender({ farm: CHRONICLE_FARM, limit: 8 });
    expect(result.current).toMatchObject({ data: undefined, isLoading: true, isPlaceholderData: false });
  });

  it('reports a failed request', async () => {
    respond = () => failed(500);
    const { result } = render();
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    expect(result.current.data).toBeUndefined();
  });
});

describe('useUserRewardsBalance', () => {
  const render = () =>
    renderHook(() => useUserRewardsBalance({ contractAddress: CHRONICLE_FARM, address: WALLET }), {
      wrapper: makeWrapper()
    });

  it('reads a wallet that never supplied (404 envelope) as an empty position', async () => {
    respond = () => failed(404);
    const { result } = render();
    await waitFor(() => expect(result.current.data?.rewardBalance).toBe(''));
    expect(result.current.error).toBeNull();
  });

  it('reports any other failure', async () => {
    respond = () => failed(500);
    const { result } = render();
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    expect(result.current.data).toBeUndefined();
  });
});
