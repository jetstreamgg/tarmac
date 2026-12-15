import { URL_BA_LABS_DATA_API } from '../constants';
import { fetchJson } from '../shared/fetchJson';

/**
 * A day of BA Labs' savings totals, split by product. `total_susds` is sUSDS
 * only (it tracks `sUSDS.totalAssets()`); the legacy DSR is `total_dsr`. A
 * product's fields are null on the days before it launched.
 */
export type BaLabsSavingsRow = {
  /** UTC day, `YYYY-MM-DD`. */
  date: string;
  total_susds: string | null;
  total_stusds: string | null;
  total_dsr: string | null;
};

/** The envelope of the data API; a failed request carries no `data`. */
type BaLabsDataEnvelope<T> = { data?: T; status?: number; success?: boolean };

const SAVINGS_URL = `${URL_BA_LABS_DATA_API}/sky/savings/`;

async function fetchData<T>(url: URL, label: string): Promise<T> {
  const body = await fetchJson<BaLabsDataEnvelope<T>>(url, { label });
  if (!body?.success || body.data === undefined) {
    throw new Error(`${label} error: ${body?.status ?? 'no data'}`);
  }
  return body.data;
}

/** Today's totals, the same row the daily history ends with. */
export const savingsTotalsUrl = (): URL => new URL(SAVINGS_URL);

/**
 * The daily history, oldest first: `daysAgo + 1` rows ending today. A value
 * past the series' length (9999) returns all of it, back to 2019-11.
 */
export const savingsHistoricUrl = (daysAgo: number): URL =>
  new URL(`${SAVINGS_URL}historic/?days_ago=${daysAgo}`);

export const fetchSavingsTotals = (url: URL) => fetchData<BaLabsSavingsRow>(url, 'BA Labs savings totals');

export const fetchSavingsHistoric = (url: URL) =>
  fetchData<BaLabsSavingsRow[]>(url, 'BA Labs savings historic');
