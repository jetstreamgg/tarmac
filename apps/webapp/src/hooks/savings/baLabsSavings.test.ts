import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEther } from 'viem';
import { URL_BA_LABS_DATA_API } from '../constants';
import {
  fetchSavingsHistoric,
  fetchSavingsTotals,
  savingsHistoricUrl,
  savingsTotalsUrl
} from './baLabsSavings';
import { transformSavingsChartData } from './useSavingsChartInfo';

const row = (date: string, total_susds: string | null) => ({
  date,
  total_susds,
  total_stusds: null,
  total_dsr: '181432962.176202773324295323'
});

const respondWith = (body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => body }))
  );

afterEach(() => vi.unstubAllGlobals());

describe('BA Labs savings endpoints', () => {
  it('asks the historic endpoint for a number of days back', () => {
    expect(savingsHistoricUrl(366).href).toBe(
      'https://sky.data.blockanalitica.com/v1/sky/savings/historic/?days_ago=366'
    );
    expect(savingsTotalsUrl().href).toBe('https://sky.data.blockanalitica.com/v1/sky/savings/');
  });

  it('unwraps the data envelope', async () => {
    const rows = [row('2026-12-03', '2495200000'), row('2026-12-04', '2513998855.2')];
    respondWith({ data: rows, status: 200, success: true });
    await expect(fetchSavingsHistoric(savingsHistoricUrl(1))).resolves.toEqual(rows);
  });

  it('rejects an error envelope', async () => {
    respondWith({ message: 'Wrong value for days_ago', status: 400, success: false });
    await expect(fetchSavingsTotals(savingsTotalsUrl())).rejects.toThrow('400');
  });

  // The page's CSP meta tag is built in vite.config.ts; a host missing from it is blocked in the browser.
  it('is allowed by the page CSP', () => {
    const viteConfig = readFileSync(join(__dirname, '..', '..', '..', 'vite.config.ts'), 'utf8');
    const connectSrc = viteConfig.match(/^\s*connect-src([^;]*);/m)?.[1].split(/\s+/) ?? [];
    expect(connectSrc).toContain(new URL(URL_BA_LABS_DATA_API).origin);
  });
});

describe('transformSavingsChartData', () => {
  it('charts the sUSDS total of each day, without the DSR', () => {
    expect(transformSavingsChartData([row('2026-12-04', '2513998855.5')])).toEqual([
      { blockTimestamp: Date.UTC(2026, 11, 4) / 1000, amount: parseEther('2513998855.5') }
    ]);
  });

  it('drops the days before sUSDS launched instead of charting them as zero', () => {
    const parsed = transformSavingsChartData([
      row('2019-11-13', null),
      row('2024-09-16', null),
      row('2024-09-17', '10462.05')
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].blockTimestamp).toBe(Date.UTC(2024, 8, 17) / 1000);
  });
});
