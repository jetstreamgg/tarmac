import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  daysAgoForRows,
  farmDepositorUrl,
  farmHistoricUrl,
  farmsHistoricUrl,
  fetchFarmDepositor,
  fetchFarmsHistoric,
  stakingFarmsHistoricUrl
} from './baLabsFarms';
import { fetchRewardsChartInfo } from './useMultipleRewardsChartInfo';
import { transformRewardsChartData, transformStakingFarmChartData } from './useRewardsChartInfo';

const SPK_FARM = '0x173e314c7635b45322cd8cb14f44b312e079f3af';
const CHRONICLE_FARM = '0x10ab606b067c9c461d8893c47c7512472e19e2ce';
const STAKING_USDS_FARM = '0x38e4254bd82ed5ee97cd1c4278faae748d998865';
const DEPRECATED_STAKING_SPK_FARM = '0x99cbc0e4e6427f6939536ed24d1275b95ff77404';

const farmRow = (address: string, date: string, rate: string | null) => ({
  address,
  date,
  apy: rate === null ? null : String(parseFloat(rate) * 100),
  rate,
  total_supply: '269365109.651532300787289571',
  total_farmed: '1645170405.251',
  unique_suppliers: 361
});

const stakingRow = (address: string, date: string, rate: string) => ({
  address,
  date,
  rate,
  reward_symbol: 'USDS',
  daily_reward: '53848.06771897',
  daily_reward_usd: '53848.06771897',
  total_staking: '8571278453.242',
  total_staking_usd: '366250728.307',
  sky_price: '0.04273'
});

const envelope = (data: unknown) => ({ data, status: 200, success: true });

const respondWith = (bodyFor: (url: string) => unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL | string) => ({ ok: true, json: async () => bodyFor(String(url)) }))
  );

afterEach(() => vi.unstubAllGlobals());

describe('BA Labs farms endpoints', () => {
  it('builds the farm URLs on the data API, lowercased', () => {
    expect(farmHistoricUrl(SPK_FARM.toUpperCase().replace('0X', '0x'), 7).href).toBe(
      `https://sky.data.blockanalitica.com/v1/farms/${SPK_FARM}/historic/?days_ago=7`
    );
    expect(farmsHistoricUrl(99).href).toBe(
      'https://sky.data.blockanalitica.com/v1/farms/historic/?days_ago=99'
    );
    expect(stakingFarmsHistoricUrl(0).href).toBe(
      'https://sky.data.blockanalitica.com/v1/staking/farms/historic/?days_ago=0'
    );
    expect(farmDepositorUrl(SPK_FARM, '0x07F56A3A9868E38EAFE7C82A28B7DC51106D138A').href).toBe(
      `https://sky.data.blockanalitica.com/v1/farms/${SPK_FARM}/depositors/0x07f56a3a9868e38eafe7c82a28b7dc51106d138a/`
    );
  });

  // `days_ago=N` answers N + 1 days; callers ask for a number of rows (8 for a week).
  it('turns a row count into days_ago', () => {
    expect(daysAgoForRows(8)).toBe(7);
    expect(daysAgoForRows(1)).toBe(0);
    expect(daysAgoForRows(9999)).toBe(9998);
    expect(daysAgoForRows(0)).toBe(0);
  });

  it('rejects an error envelope', async () => {
    respondWith(() => ({ data: null, status: 404, success: false }));
    await expect(fetchFarmDepositor(farmDepositorUrl(SPK_FARM, '0xdead'))).rejects.toThrow('404');
  });

  it('unwraps the data envelope', async () => {
    const rows = [farmRow(SPK_FARM, '2026-12-10', '0.0508')];
    respondWith(() => envelope(rows));
    await expect(fetchFarmsHistoric(farmHistoricUrl(SPK_FARM, 0))).resolves.toEqual(rows);
  });
});

describe('transformRewardsChartData', () => {
  it('returns the series newest first, with the rate as a fraction', () => {
    const parsed = transformRewardsChartData([
      farmRow(SPK_FARM, '2026-12-08', '0.0507'),
      farmRow(SPK_FARM, '2026-12-10', '0.0508'),
      farmRow(SPK_FARM, '2026-12-09', '0.0506')
    ]);
    expect(parsed.map(point => point.blockTimestamp)).toEqual([
      Date.UTC(2026, 11, 10) / 1000,
      Date.UTC(2026, 11, 9) / 1000,
      Date.UTC(2026, 11, 8) / 1000
    ]);
    expect(parsed[0]).toEqual({
      blockTimestamp: Date.UTC(2026, 11, 10) / 1000,
      rate: '0.0508',
      totalSupplied: '269365109.651532300787289571',
      suppliers: 361,
      totalRewarded: '1645170405.251'
    });
  });

  it('reads a farm with no rate as a zero rate', () => {
    expect(transformRewardsChartData([farmRow(CHRONICLE_FARM, '2026-12-10', null)])[0].rate).toBe('0');
  });
});

describe('transformStakingFarmChartData', () => {
  it('maps the staked total, newest first, with no supplier count', () => {
    const parsed = transformStakingFarmChartData([
      stakingRow(STAKING_USDS_FARM, '2026-12-09', '0.1063'),
      stakingRow(STAKING_USDS_FARM, '2026-12-10', '0.1097')
    ]);
    expect(parsed[0]).toEqual({
      blockTimestamp: Date.UTC(2026, 11, 10) / 1000,
      rate: '0.1097',
      totalSupplied: '8571278453.242'
    });
    expect(parsed[1].rate).toBe('0.1063');
  });
});

describe('fetchRewardsChartInfo', () => {
  const routes = (farms: unknown, staking: unknown) => (url: string) =>
    url.includes('/staking/farms/') ? staking : farms;

  it('returns each farm from its own endpoint, aligned to the addresses asked for', async () => {
    respondWith(
      routes(
        envelope([farmRow(SPK_FARM, '2026-12-10', '0.0508'), farmRow(CHRONICLE_FARM, '2026-12-10', null)]),
        envelope([stakingRow(STAKING_USDS_FARM, '2026-12-10', '0.1097')])
      )
    );

    const series = await fetchRewardsChartInfo(
      [STAKING_USDS_FARM, DEPRECATED_STAKING_SPK_FARM, SPK_FARM.toUpperCase().replace('0X', '0x')],
      7
    );

    expect(series).toHaveLength(3);
    expect(series[0][0].rate).toBe('0.1097');
    expect(series[1]).toEqual([]);
    expect(series[2][0]).toMatchObject({ rate: '0.0508', suppliers: 361 });
  });

  it('keeps one endpoint when the other fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    respondWith(
      routes(
        { data: null, status: 500, success: false },
        envelope([stakingRow(STAKING_USDS_FARM, '2026-12-10', '0.1097')])
      )
    );

    const series = await fetchRewardsChartInfo([SPK_FARM, STAKING_USDS_FARM], 7);

    expect(series[0]).toEqual([]);
    expect(series[1][0].rate).toBe('0.1097');
  });
});
