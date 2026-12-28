import { URL_BA_LABS_DATA_API } from '../constants';
import { fetchBaLabsData } from '../shared/fetchBaLabsData';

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

const SAVINGS_URL = `${URL_BA_LABS_DATA_API}/sky/savings/`;

/** Today's totals, the same row the daily history ends with. */
export const savingsTotalsUrl = (): URL => new URL(SAVINGS_URL);

/**
 * The daily history, oldest first: `daysAgo + 1` rows ending today. A value
 * past the series' length (9999) returns all of it, back to 2019-11.
 */
export const savingsHistoricUrl = (daysAgo: number): URL =>
  new URL(`${SAVINGS_URL}historic/?days_ago=${daysAgo}`);

export const fetchSavingsTotals = (url: URL) =>
  fetchBaLabsData<BaLabsSavingsRow>(url, 'BA Labs savings totals');

export const fetchSavingsHistoric = (url: URL) =>
  fetchBaLabsData<BaLabsSavingsRow[]>(url, 'BA Labs savings historic');
