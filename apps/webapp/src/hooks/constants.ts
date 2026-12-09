import { DataSource, TrustLevel } from './hooks';

export { ZERO_ADDRESS } from '../utils/constants';

export const TRUST_LEVELS: Record<TrustLevelEnum, TrustLevel> = {
  0: {
    level: 0,
    title: 'Trust Level 0',
    description:
      'Data from this trust level can include data directly from calls to the Ethereum nodes via various RPC endpoints.'
  },
  1: {
    level: 1,
    title: 'Trust Level 1',
    description:
      'Data from this trust level can include data from an indexed data solution such as an Envio indexer or Dune Analytics. The on-chain data is indexed by third-parties with varying levels of trust'
  },
  2: {
    level: 2,
    title: 'Trust Level 2',
    description:
      'Data from this trust level can include data from trust third-parties such as GitHub or other centralized APIs. The data is not on-chain.'
  }
};

export enum TrustLevelEnum {
  ZERO,
  ONE,
  TWO
}

export const URL_SKY_INDEXER = 'https://proxy.sky.money/indexer';

const URL_PENDLE_API_DOCS = 'https://api-v2.pendle.finance/core/docs';

/** The Sky Ecosystem indexer as a read hook's data source. */
export function indexerDataSource(urlIndexer: string): DataSource {
  return {
    title: 'Sky Ecosystem indexer',
    href: urlIndexer,
    onChain: false,
    trustLevel: TRUST_LEVELS[TrustLevelEnum.ONE]
  };
}

/** A BA Labs endpoint as a data source; the site root stands in while no URL is built. */
export function baLabsDataSource(url?: URL): DataSource {
  return {
    title: 'BA Labs API',
    href: url?.href || 'https://blockanalitica.com/',
    onChain: false,
    trustLevel: TRUST_LEVELS[TrustLevelEnum.TWO]
  };
}

/** The Pendle markets API as a data source. */
export function pendleDataSource(): DataSource {
  return {
    title: 'Pendle Markets API',
    href: URL_PENDLE_API_DOCS,
    onChain: false,
    trustLevel: TRUST_LEVELS[TrustLevelEnum.TWO]
  };
}

// The indexer's own row cap: any entity query asking for more silently gets 1000 rows back.
// Queries that need every row (e.g. summing a wallet's whole history) should page at this size,
// not HISTORY_QUERY_LIMIT, to make the fewest requests — the proxy can rate limit us.
export const INDEXER_MAX_QUERY_LIMIT = 1000;
// Page size we choose for the UI history lists (well under the indexer's cap); the indexer stores
// addresses lowercase, so history queries filter with _eq on lowercased addresses (ILIKE defeats the DB indexes).
export const HISTORY_QUERY_LIMIT = 100;
// History is append-only; without this every remount/window focus refires the full history fan-out.
export const HISTORY_STALE_TIME = 60_000;
// `meta` a history query carries so a confirmed transaction refreshes it (src/lib/historyRefresh):
// indexer-backed history refetches once the Sky indexers have processed the transaction's block;
// third-party history (Morpho, Pendle) has its own lag, so it also gets fixed follow-ups. Every
// observer of a tagged key must pass the same `meta`: the last one to fetch sets the query's options.
export const INDEXER_HISTORY_META = { history: 'indexer' } as const;
export const EXTERNAL_HISTORY_META = { history: 'external' } as const;
export const URL_BA_LABS_API_MAINNET = 'https://info-sky.blockanalitica.com/api/v1';
// BA Labs' newer data API: unpaginated `{ data, status, success }` envelopes. Its origin must stay in
// the CSP `connect-src` of vite.config.ts (baLabsSavings.test.ts).
export const URL_BA_LABS_DATA_API = 'https://sky.data.blockanalitica.com/v1';

export const BASE_CHAIN_ID = 8453;

export { TENDERLY_CHAIN_ID } from '../data/wagmi/config/testTenderlyChain';

export enum ModuleEnum {
  SAVINGS = 'SAVINGS',
  UPGRADE = 'UPGRADE',
  TRADE = 'TRADE',
  REWARDS = 'REWARDS',
  STAKE = 'STAKE',
  STUSDS = 'STUSDS',
  MORPHO = 'MORPHO',
  PENDLE = 'PENDLE'
}

export enum TransactionTypeEnum {
  DAI_TO_USDS = 'DAI_TO_USDS',
  MKR_TO_SKY = 'MKR_TO_SKY',
  SKY_TO_MKR = 'SKY_TO_MKR',
  USDS_TO_DAI = 'USDS_TO_DAI',
  TRADE = 'TRADE',
  SUPPLY = 'SUPPLY',
  WITHDRAW = 'WITHDRAW',
  REWARD = 'REWARD',
  OPEN = 'OPEN',
  SELECT_DELEGATE = 'SELECT_DELEGATE',
  SELECT_REWARD = 'SELECT_REWARD',
  BORROW = 'BORROW',
  REPAY = 'REPAY',
  STAKE = 'STAKE',
  UNSTAKE = 'UNSTAKE',
  FREE = 'FREE',
  STAKE_BORROW = 'STAKE_BORROW',
  STAKE_REPAY = 'STAKE_REPAY',
  STAKE_REWARD = 'STAKE_REWARD',
  UNSTAKE_KICK = 'UNSTAKE_KICK',
  STAKE_OPEN = 'STAKE_OPEN',
  STAKE_SELECT_DELEGATE = 'STAKE_SELECT_DELEGATE',
  STAKE_SELECT_REWARD = 'STAKE_SELECT_REWARD',
  PENDLE_BUY = 'PENDLE_BUY',
  PENDLE_SELL = 'PENDLE_SELL',
  PENDLE_REDEEM = 'PENDLE_REDEEM'
}
