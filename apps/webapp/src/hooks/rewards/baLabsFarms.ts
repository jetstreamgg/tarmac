import { URL_BA_LABS_DATA_API } from '../constants';
import { fetchBaLabsData } from '../shared/fetchBaLabsData';

/**
 * A day of one rewards farm (`/farms/`). `rate` is a fraction (0.0508 =
 * 5.08%), and null on a farm that pays points rather than a rate (Chronicle).
 * The endpoint's `apy` field is the same rate as a percentage and is being
 * removed (BA Labs, 2026-11-24), so it is not read.
 */
export type BaLabsFarmRow = {
  address: string;
  /** UTC day, `YYYY-MM-DD`. */
  date: string;
  rate: string | null;
  total_supply: string;
  total_farmed: string;
  unique_suppliers: number;
};

/**
 * A day of one staking-engine farm (`/staking/farms/`). These farms are not
 * on `/farms/`, and their rows carry no supplier count or cumulative rewards.
 */
export type BaLabsStakingFarmRow = {
  address: string;
  /** UTC day, `YYYY-MM-DD`. */
  date: string;
  rate: string | null;
  total_staking: string;
};

/** One wallet's position in a rewards farm. */
export type BaLabsFarmDepositor = {
  wallet_address: string;
  balance: string;
  claimed: string;
  /** Rewards accrued and not yet claimed. */
  reward_balance: string;
};

const FARMS_URL = `${URL_BA_LABS_DATA_API}/farms/`;
const STAKING_FARMS_URL = `${URL_BA_LABS_DATA_API}/staking/farms/`;

/**
 * The `days_ago` that returns `rows` daily rows: the historic endpoints answer
 * `days_ago=N` with the N + 1 days ending today. Callers size their requests
 * in rows, as the old paginated API did (8 rows for a week).
 */
export const daysAgoForRows = (rows: number): number => Math.max(0, Math.floor(rows) - 1);

/** One rewards farm's daily history, oldest first. */
export const farmHistoricUrl = (farm: string, daysAgo: number): URL =>
  new URL(`${FARMS_URL}${farm.toLowerCase()}/historic/?days_ago=${daysAgo}`);

/** Every rewards farm's daily history in one response, oldest first. */
export const farmsHistoricUrl = (daysAgo: number): URL =>
  new URL(`${FARMS_URL}historic/?days_ago=${daysAgo}`);

/** Every staking-engine farm's daily history in one response, oldest first. */
export const stakingFarmsHistoricUrl = (daysAgo: number): URL =>
  new URL(`${STAKING_FARMS_URL}historic/?days_ago=${daysAgo}`);

/** A wallet's position in a rewards farm; a wallet that never supplied gets a 404 envelope. */
export const farmDepositorUrl = (farm: string, wallet: string): URL =>
  new URL(`${FARMS_URL}${farm.toLowerCase()}/depositors/${wallet.toLowerCase()}/`);

export const fetchFarmsHistoric = (url: URL) =>
  fetchBaLabsData<BaLabsFarmRow[]>(url, 'BA Labs farms historic');

export const fetchStakingFarmsHistoric = (url: URL) =>
  fetchBaLabsData<BaLabsStakingFarmRow[]>(url, 'BA Labs staking farms historic');

export const fetchFarmDepositor = (url: URL) =>
  fetchBaLabsData<BaLabsFarmDepositor>(url, 'BA Labs farm depositor');
