import { ReadHook } from '../hooks';
import { ModuleEnum, TransactionTypeEnum } from '../constants';
import { PendleHistoryAction } from './constants';

/**
 * Configuration for a Pendle market.
 *
 * Each entry pins a specific PT market we support. Adding a new market is a
 * config-only change — no codegen, no on-chain registration. PT addresses live
 * here (not in wagmi codegen) because they rotate every time a market expires.
 *
 * `expiry` is hardcoded because Pendle market expiry is immutable after
 * deployment. We treat the config as the source of truth — no on-chain reads
 * required to determine maturity. Maturity status comes from `isMarketMatured`
 * in helpers.ts.
 */
export type PendleMarketConfig = {
  /** Display name for the market (e.g. "PT-sUSDS") */
  name: string;
  /**
   * URL slug for the market's detail route (`/earn/fixed/:slug`). Unique across
   * PENDLE_MARKETS (enforced by test). Kept short while unambiguous; a second
   * market on the same underlying disambiguates itself (e.g. by maturity).
   */
  slug: string;
  /** The Pendle Market contract address (mainnet) */
  marketAddress: `0x${string}`;
  /** The PT token contract address */
  ptToken: `0x${string}`;
  /**
   * The PT token's on-chain symbol, maturity included (e.g. "PT-sUSDS-26NOV2026").
   * Immutable like the addresses; copy it from the PT contract's `symbol()`.
   */
  ptSymbol: string;
  /** The YT token contract address (paired with PT, used for redeemPyToToken post-maturity) */
  ytToken: `0x${string}`;
  /** The SY (ERC-5115) token contract address */
  syToken: `0x${string}`;
  /**
   * Pendle's "underlyingAsset" — the SY's wrapped yield-bearing token. Used as
   * tokenMintSy / tokenRedeemSy when the user picks a non-direct token and the
   * call routes through the aggregator.
   */
  underlyingToken: `0x${string}`;
  /** Display symbol for the underlying token (e.g. "sUSDS") */
  underlyingSymbol: string;
  /** Underlying token decimals */
  underlyingDecimals: number;
  /**
   * Tokens SY accepts directly via getTokensIn() / getTokensOut() — no aggregator
   * hop. When the user picks one of these, the call sets pendleSwap=0x0 and
   * tokenMintSy=userPicked. Defaults to [underlyingToken] for single-input SYs;
   * set explicitly when SY accepts multiple tokens (PT-sUSDS accepts DAI, USDS,
   * sUSDS).
   */
  syAcceptedTokens?: `0x${string}`[];
  /** Market expiry as a UNIX timestamp in seconds (immutable post-deploy) */
  expiry: number;
  /**
   * How the underlying converts to USDS for earnings display:
   *   - 'pegged'  → 1 underlying ≈ 1 USDS (e.g. PT-sUSDS, where 1 PT pays 1 USDS at maturity)
   *   - 'sUSDS'   → multiply by chi from sUSDS.previewRedeem(1e18)
   *   - undefined → no USDS conversion; display in underlying token symbol
   */
  usdsEquivalence?: 'pegged' | 'sUSDS';
};

/**
 * An incentive campaign paying PT buyers on top of a market's fixed rate
 * (Pendle's "Campaign Boost for PT", APP-717), from Pendle's public
 * `/v1/portal-campaigns`. Read through `getPendleRateBreakdown`, which only
 * reports it inside its window, so the UI drops back to the bare fixed rate
 * once the campaign ends or stops being listed.
 */
export type PendleBoostConfig = {
  /** Boost APR as a decimal (0.015 = 1.50%), as last priced by Pendle. */
  apr: number;
  /** Symbol of the token the boost is paid in (e.g. "USDS"). */
  rewardSymbol: string;
  /** Start of the campaign's reward window, as a UNIX timestamp in seconds (inclusive). */
  startsAt: number;
  /** End of the campaign's reward window, as a UNIX timestamp in seconds (exclusive). */
  endsAt: number;
};

/** A market's fixed rate split into what adds up to the rate on offer. */
export type PendleRateBreakdown = {
  /** Fixed (implied) APY plus the boost, decimal. */
  netRate: number;
  /** The market's implied APY, decimal. */
  fixedApy: number;
  /** The active boost's APR, decimal. */
  boostApr: number;
  /** Symbol of the token the boost is paid in. */
  rewardSymbol: string;
};

/**
 * The /convert quote we feed into usePendleConvert.
 *
 * We never use the API's raw calldata or tx.to — usePendleConvert constructs
 * the call from known values (receiver, market, amounts, slippage) and forces
 * every dangerous field (pendleSwap, swapData, limit) to its empty form. The
 * only API value the call actually depends on is `amountOut` (used to derive
 * minOut) and `apiContractParams[3]` (the `guessPtOut` solver hint, Buy only).
 */
/**
 * Pendle's on-chain SwapData struct (matches `swapData` arg in
 * swapExactTokenForPt / swapExactPtForToken). Populated by the API when an
 * aggregator hop is needed; empty otherwise (see PENDLE_EMPTY_SWAP_DATA).
 */
export type PendleSwapData = {
  /** Pendle's SwapType enum — non-zero indicates an aggregator route */
  swapType: number;
  /** External aggregator router address (KyberSwap, Odos, OKX, Paraswap, …) */
  extRouter: `0x${string}`;
  /** Encoded calldata to forward to the external aggregator */
  extCalldata: `0x${string}`;
  /** Whether output amounts must be scaled (Pendle internal) */
  needScale: boolean;
};

/**
 * Aggregator route returned by /convert when the input/output token differs
 * from the SY's accepted token (i.e. when `enableAggregator: true` is set on
 * the request). buildVerifiedArgs validates `pendleSwap` against
 * PENDLE_PINNED_PENDLESWAP_ADDRESSES before allowing the call.
 */
export type PendleAggregatorRoute = {
  /** MUST equal a Pendle-deployed PendleSwap forwarder; rejected otherwise. */
  pendleSwap: `0x${string}`;
  /** Aggregator forwarding payload */
  swapData: PendleSwapData;
  /**
   * The token the aggregator delivers to SY — `tokenMintSy` for BUY, `tokenRedeemSy`
   * for WITHDRAW/EXIT. Pendle picks the cheapest SY-accepted route, so for
   * multi-input SYs this can be any token in `getTokensIn() / getTokensOut()` and
   * is NOT necessarily the configured `underlyingToken`. buildVerifiedArgs
   * verifies it against `syAcceptedTokens` before signing.
   */
  tokenMintSyOrRedeem: `0x${string}`;
};

/** Pendle's price-impact breakdown — present only when an aggregator hop is in the route. */
export type PendlePriceImpactBreakdown = {
  /** Slippage from Pendle's own AMM (decimal, signed) */
  internalPriceImpact: number;
  /** Slippage from the external aggregator hop (decimal, signed) */
  externalPriceImpact: number;
};

export type PendleConvertQuote = {
  /** Function name as reported by Pendle's contractParamInfo */
  method: string;
  /** Output amount the API computed (in output-token wei) */
  amountOut: bigint;
  /**
   * The API's calculated minimum output (`minPtOut` for Buy, `minTokenOut`
   * nested in `output` for Withdraw). Used directly as the on-chain min
   * tolerance. If a compromised API tampers with this, our other defenses
   * (pinned router, override receiver/market/amounts, force-empty
   * pendleSwap/swapData/limit) still bound the blast radius.
   */
  apiMinOut: bigint;
  /** Effective APY at user's input amount (decimal, e.g. 0.04 = 4%) */
  effectiveApy: number;
  /** Implied APY (market-wide, decimal) */
  impliedApy: number;
  /** Price impact (decimal, signed) */
  priceImpact: number;
  /** Internal/external price-impact split — present only on aggregator routes */
  priceImpactBreakdown?: PendlePriceImpactBreakdown;
  /** Aggregator name as reported by Pendle ("KYBERSWAP", "ODOS", …); display only */
  aggregatorType?: string;
  /**
   * Aggregator forwarding payload — present iff the route uses an aggregator.
   * When present, buildVerifiedArgs takes the aggregator branch:
   * `tokenMintSy`/`tokenRedeemSy` is set to the underlying token (not the
   * user-selected input/output), and `pendleSwap` + `swapData` are forwarded
   * after the pinned-pendleSwap check.
   */
  aggregatorRoute?: PendleAggregatorRoute;
  /**
   * Trade fee in USD as reported by the API. Undocumented beyond `fee.usd`;
   * appears to track Pendle's own swap fee (populated on non-aggregator routes
   * too), but Pendle could fold aggregator-side fees in without notice.
   * Surface as-is.
   */
  feeUsd?: number;
  /** ms epoch when this quote was fetched (for staleness check) */
  fetchedAt: number;
  /**
   * The API's parsed contract args. Each entry corresponds positionally to
   * `apiContractParamsName`. The only entry buildVerifiedArgs reads is the
   * `guessPtOut` struct on Buy quotes; everything else is rebuilt from
   * known values.
   */
  apiContractParams: unknown[];
  /** Names matching `apiContractParams` positionally (e.g. ["receiver","market",...]) */
  apiContractParamsName: string[];
};

/** Hook return type for read hooks that surface a single quote */
export type PendleQuoteHook = ReadHook & {
  data?: PendleConvertQuote;
};

export type PendleMarketStats = {
  /** Implied APY headline (decimal) */
  impliedApy: number;
  /** Total TVL in USD (raw number) */
  tvl?: number;
  /** Total TVL display string (e.g. "$10.5M") */
  formattedTvl?: string;
  /** Underlying APY of the SY (decimal) */
  underlyingApy?: number;
  /** Market liquidity in USD (raw number) */
  liquidity?: number;
  /** Market expiry as a UNIX timestamp in seconds (matches the on-chain expiry()) */
  expirySec?: number;
  /** Market deployment timestamp in seconds (start of the maturity window) */
  startTimestampSec?: number;
  /** A PT buyer campaign Pendle lists for the market, if any (see `getPendleRateBreakdown`). */
  boost?: PendleBoostConfig;
};

/**
 * Per-market stats keyed by `marketAddress` exactly as it appears in
 * PENDLE_MARKETS. Markets the API didn't return (e.g. misconfigured) are absent.
 */
export type PendleMarketsStats = Record<`0x${string}`, PendleMarketStats>;

export type PendleMarketsStatsHook = ReadHook & {
  data?: PendleMarketsStats;
};

/**
 * Per-market user PT balance, keyed by `marketAddress` as it appears in
 * PENDLE_MARKETS. Markets the user does not hold are present with `0n`.
 */
export type PendleUserPtBalances = Record<`0x${string}`, bigint>;

export type PendleUserPtBalancesHook = ReadHook & {
  data?: PendleUserPtBalances;
  /**
   * Markets whose balance could not be read, by `marketAddress`. Their `0n` in
   * `data` means "unknown", not "none held".
   */
  unreadMarkets: `0x${string}`[];
};

// ---------------------------------------------------------------------------
// Pendle API transport types (/convert and /v2/markets/all)
// ---------------------------------------------------------------------------

export type PendleConvertRequest = {
  receiver: `0x${string}`;
  /** Decimal: 0.002 = 0.2% */
  slippage: number;
  inputs: Array<{ token: `0x${string}`; amount: string }>;
  outputs: Array<`0x${string}`>;
  additionalData?: string;
  /**
   * When true, Pendle's API may return a route that uses an external
   * aggregator (KyberSwap, Odos, …) in front of / behind the SY conversion.
   * Set only when the user-selected input/output token differs from the
   * market's underlying token.
   */
  enableAggregator?: boolean;
};

/**
 * The relevant fields we care about from /convert. Pendle returns a richer
 * response with several routes; we always read `routes[0]` (the recommended
 * route) and pluck what we need.
 */
export type PendleConvertRouteRaw = {
  contractParamInfo: {
    method: string;
    contractCallParamsName: string[];
    contractCallParams: unknown[];
  };
  tx: {
    to: `0x${string}`;
    data: `0x${string}`;
    from: `0x${string}`;
  };
  outputs: Array<{ token: `0x${string}`; amount: string }>;
  data: {
    aggregatorType: string;
    priceImpact: number;
    /** Present only on aggregator routes (when enableAggregator was true and a hop was needed). */
    priceImpactBreakDown?: {
      internalPriceImpact: number;
      externalPriceImpact: number;
    };
    impliedApy?: { before: number; after: number };
    effectiveApy?: number;
    fee?: { usd: number };
  };
};

export type PendleConvertResponseRaw = {
  action: string;
  inputs: Array<{ token: `0x${string}`; amount: string }>;
  requiredApprovals: Array<{ token: `0x${string}`; amount: string }>;
  routes: PendleConvertRouteRaw[];
};

/**
 * Per-market detail bag returned under `details`. Only the fields we actually
 * use are typed; the API includes many more (swapFeeApy, pendleApy,
 * ytFloatingApy, yieldRange, etc.) — add them here as needed.
 */
export type PendleMarketDetailsRaw = {
  liquidity?: number;
  totalTvl?: number;
  tradingVolume?: number;
  underlyingApy?: number;
  impliedApy?: number;
  swapFeeApy?: number;
};

/**
 * One entry in the `results` array. References to other tokens come back as
 * "<chainId>-<address>" strings (e.g. "1-0xb87511..."). `expiry` is an ISO
 * timestamp string.
 */
export type PendleMarketSummaryRaw = {
  name: string;
  address: `0x${string}`;
  expiry: string;
  pt: string;
  yt: string;
  sy: string;
  underlyingAsset: string;
  accountingAsset?: string;
  chainId: number;
  details: PendleMarketDetailsRaw;
  isNew?: boolean;
  isPrime?: boolean;
  timestamp?: string;
  categoryIds?: string[];
  isVolatile?: boolean;
};

/**
 * One entry of /v1/portal-campaigns: a partner campaign that is funded and
 * distributing. Only the fields we read are typed.
 */
export type PendlePortalCampaignRaw = {
  chainId: number;
  marketAddress: string;
  /** Which holders the campaign pays, e.g. "PT_BUYERS", "YT_HOLDERS", "LP_HOLDERS". */
  receiverType: string;
  /** Reward tokens and their budgets. */
  tokens?: Array<{ chainId: number; address: string; amount?: number }>;
  /** Start of the reward window (ISO timestamp). */
  epochStart: string;
  /** End of the reward window (ISO timestamp). */
  epochEnd: string;
  /** "READY" for a funded, distributing campaign: the only kind the endpoint lists. */
  status?: string;
  /** Last computed APR as a decimal; absent or null until the campaign is priced. */
  apr?: number | null;
};

/**
 * One entry of /v2/dashboard/merkle-rewards/{user}: a wallet's rewards for one
 * market (or named campaign) and reward token. Only the fields we read are typed.
 */
export type PendleMerkleRewardEntryRaw = {
  /** Reward token address. */
  token: string;
  chainId: number;
  /** `<chainId>-<marketAddress>`; absent on rewards that name a campaign instead of a market. */
  assetId?: string;
  /** One row per distribution window that has been paid out and not yet claimed. */
  claimable?: Array<{
    /** Amount in the reward token's decimals, as a string. */
    amount: string;
    /** Which position earned it: "PT", "YT", "LP", "SY" or "LO". */
    source?: { position?: string };
  }>;
};

export type PendleMerkleRewardsResponseRaw = {
  rewards?: PendleMerkleRewardEntryRaw[];
};

/**
 * Boost rewards a wallet can claim for a market: paid out by Pendle for PT
 * held there and not yet claimed (APP-717). Claimed on Pendle's dashboard.
 */
export type PendleClaimableReward = {
  tokenSymbol: string;
  /** The reward token's mainnet address. */
  tokenAddress: `0x${string}`;
  tokenDecimals: number;
  /** Claimable amount in whole tokens. */
  amount: number;
  formattedAmount: string;
};

/** One distributor's entry in `GET /v2/merkle/{user}/proof`. */
export type PendleMerkleProofResultRaw = {
  /** Chain the distributor is on. */
  chainId: number;
  distributorAddress: string;
  /** The root the proofs below were built against. */
  merkleRoot: string;
  proof?: Array<{
    token: string;
    proof: string[];
    /** Everything the wallet has ever accrued in this token, in its decimals, as a string. */
    accruedAmount: string;
  }>;
};

export type PendleMerkleProofResponseRaw = {
  results?: PendleMerkleProofResultRaw[];
};

/**
 * One reward token a wallet can claim from Pendle's merkle distributor now
 * (APP-717), with what the `claim` call needs. The distributor pays a token's
 * whole unclaimed balance in one go, across every Pendle market the wallet
 * earned it in, so `claimable` can exceed what the app's own markets paid.
 */
export type PendleRewardClaim = {
  tokenAddress: `0x${string}`;
  tokenSymbol: string;
  tokenDecimals: number;
  /** Lifetime accrued amount the proof attests to: the `claim` argument. */
  totalAccrued: bigint;
  /** What the claim pays out: accrued less what the distributor has already paid. */
  claimable: bigint;
  formattedClaimable: string;
  proof: `0x${string}`[];
  /** The app's markets (as in PENDLE_MARKETS) whose PT earned this token. */
  marketAddresses: string[];
};

export type PendleMarketsAllResponseRaw = {
  total: number;
  limit: number;
  skip: number;
  results: PendleMarketSummaryRaw[];
};

// ---------------------------------------------------------------------------
// Pendle API transport types (/v1/pnl/transactions)
// ---------------------------------------------------------------------------

/**
 * One entry in /v1/pnl/transactions `results`. The endpoint covers every
 * PnL-affecting action (mintPy, buyPt, sellPt, redeemPy, swapPtToYt, …) and
 * is unfiltered by market — callers narrow to PENDLE_MARKETS and the actions
 * we surface (buyPt, sellPt, redeemPy). `action` stays a free string so
 * unknown values pass through untouched and get filtered client-side.
 *
 * `market` comes back as a raw address ("0xc5b32…") on this endpoint —
 * other Pendle endpoints prefix it with "<chainId>-", so the resolver in
 * usePendleAllPnlTransactions accepts both forms when looking up
 * PENDLE_MARKETS.
 *
 * `txValueAsset` is the magnitude of the underlying-token movement caused
 * by this transaction (positive on both spend and receive sides — sign is
 * implied by the action). Zero on YT-only redeems where no underlying
 * actually moved.
 *
 * `effectivePtExchangeRate` is the PT-per-underlying rate the trade executed
 * at. Multiplying `txValueAsset * effectivePtExchangeRate` reproduces v5's
 * `notional.pt` for buyPt/sellPt rows (verified against a live wallet).
 *
 * `assetUsd` is the underlying token's USD price at trade time;
 * `txValueAsset * assetUsd` yields the USD-denominated trade value.
 *
 * Fields not consumed (ptData/ytData/lpData, priceInAsset) are intentionally
 * omitted — the wire shape diverges from Pendle's OpenAPI for ptData.unit
 * (claimed delta, actually a running balance / 0 / per-tx delta depending on
 * action), and leaving them off keeps us from being tempted to read
 * unreliable values.
 *
 * `profit` is the per-transaction realized profit and covers EVERY action —
 * including the LP/reward actions the history view filters out — so earnings
 * math must read it from raw rows, not normalized history rows. Optional and
 * consumed only behind Number.isFinite guards (computePendleEarnings).
 */
export type PendlePnlTransactionRaw = {
  chainId: number;
  market: string;
  timestamp: string;
  action: string;
  txHash: `0x${string}`;
  txValueAsset: number;
  assetUsd: number;
  effectivePtExchangeRate: number;
  profit?: { usd?: number; asset?: number; eth?: number };
};

export type PendlePnlTransactionsResponseRaw = {
  total: number;
  results: PendlePnlTransactionRaw[];
};

// ---------------------------------------------------------------------------
// Pendle API transport types (/v1/pnl/gained and /v1/dashboard/positions)
// ---------------------------------------------------------------------------

/** USD/asset/ETH triple used across Pendle's PnL payloads. */
export type PendlePnlValueRaw = { usd?: number; asset?: number; eth?: number };

/**
 * One entry in /v1/pnl/gained/{user}/positions `positions`. Covers the user's
 * whole activity in the market (PT, YT and LP alike): `netGain` is the
 * lifetime realized gain, `totalSpent` the open cost basis. The endpoint
 * IGNORES a chainId query param (verified live 2026-08-19) — every chain
 * comes back and callers must filter on the `chainId` field.
 */
export type PendlePnlGainedPositionRaw = {
  market: string;
  chainId: number;
  pnl: {
    netGain: PendlePnlValueRaw;
    totalSpent: PendlePnlValueRaw;
  };
  ptBalance?: number;
  ytBalance?: number;
  lpBalance?: number;
};

export type PendlePnlGainedPositionsResponseRaw = {
  total: number;
  positions: PendlePnlGainedPositionRaw[];
};

/**
 * One market's holdings inside /v1/dashboard/positions/database/{user}.
 * `marketId` is the "<chainId>-<address>" form; `valuation` is USD directly —
 * the reason this endpoint was chosen as the current-value source over
 * /v1/prices/assets (which would need our own balance × price math).
 */
export type PendleDashboardMarketPositionRaw = {
  marketId: string;
  pt: { valuation: number; balance: string };
  yt: { valuation: number; balance: string };
  lp: { valuation: number; balance: string };
};

/** Per-chain grouping in the dashboard positions response. */
export type PendleDashboardChainPositionsRaw = {
  chainId: number;
  openPositions: PendleDashboardMarketPositionRaw[];
  closedPositions: PendleDashboardMarketPositionRaw[];
};

export type PendleDashboardPositionsResponseRaw = {
  positions: PendleDashboardChainPositionsRaw[];
};

/**
 * Normalized history row exposed to the UI.
 * All rows originate from /v1/pnl/transactions and are discriminated by
 * `action` after the transport boundary maps wire values (buyPt/sellPt/
 * redeemPy) to the canonical PendleHistoryAction enum.
 *
 * `valueUsd` is USD-denominated (txValueAsset × assetUsd) for every row.
 */
export type PendleHistoryRow = {
  /** `${txHash}:${action}` — the PnL feed has no id of its own, and the
   * action discriminates the rare multi-action tx (e.g. buy + sell in one zap). */
  id: string;
  txHash: `0x${string}`;
  timestamp: string;
  action: PendleHistoryAction;
  /**
   * PT amount this transaction acted on, in PT units.
   *   - Trades (BUY_PT/SELL_PT): `txValueAsset * effectivePtExchangeRate`,
   *     verified to match v5's `notional.pt` to ≥4 decimals across a real
   *     wallet's history.
   *   - Redeems (REDEEM_PY): `txValueAsset` (1 PT ≈ 1 underlying at
   *     redemption — the underlying received equals the PT redeemed).
   */
  ptAmount: number;
  /** USD-denominated trade value (txValueAsset × assetUsd from the PnL feed). */
  valueUsd: number;
};

export type PendleMarketHistoryHook = ReadHook & {
  data?: PendleHistoryRow[];
};

/**
 * Normalized history row tagged with its source market. Returned by
 * useAllPendleMarketsHistory, which merges per-market feeds across every
 * entry in PENDLE_MARKETS so the overview can show activity for matured
 * markets the user can no longer click into.
 */
export type PendleCombinedHistoryRow = PendleHistoryRow & {
  market: PendleMarketConfig;
};

export type PendleCombinedMarketHistoryHook = ReadHook & {
  data?: PendleCombinedHistoryRow[];
};

/**
 * Adapter shape for the cross-module combined history used by the user
 * activity modal. Mirrors the field set the BalancesHistoryItem renderer
 * expects (blockTimestamp/transactionHash/module/type/chainId) and carries
 * the Pendle-specific bits the display helpers consume.
 *
 * `ptAmount` is the raw PT integer (PT decimals = underlying decimals per
 * Pendle convention), so `formatBigInt(amount, { unit: decimals })` renders
 * the same number a user would see on a block explorer or the per-market
 * history table. `underlyingSymbol` carries the PT ticker ("PT-sUSDS", …)
 * shown as the row's right-hand unit.
 */
export interface PendleHistoryItem {
  blockTimestamp: Date;
  transactionHash: string;
  module: ModuleEnum.PENDLE;
  type: TransactionTypeEnum.PENDLE_BUY | TransactionTypeEnum.PENDLE_SELL | TransactionTypeEnum.PENDLE_REDEEM;
  /** Always mainnet — Pendle's API doesn't serve other chains we support. */
  chainId: 1;
  /**
   * Underlying-token amount the user spent (BUY) or received (SELL/REDEEM),
   * in the underlying's native decimals. Naming matches the `assets` field on
   * Savings/Morpho rows so getAmount can read it via the same `'assets' in
   * item` discriminator.
   */
  assets: bigint;
  /** Underlying-token decimals — used by formatBigInt at render time. */
  underlyingDecimals: number;
  /** PT ticker ("PT-sUSDS") — the row's unit; amounts are PT-denominated. */
  underlyingSymbol: string;
  /** Same PT ticker, for breadcrumb context; `market.name` is the product display name, not a ticker. */
  marketName: string;
  /** Source market address — useful for downstream linking; not currently rendered. */
  marketAddress: `0x${string}`;
}

export type PendleHistoryHook = ReadHook & {
  data?: PendleHistoryItem[];
};

/** Per-market user PT balance + USD valuation, scoped to markets we support. */
export type PendleMarketUserAsset = {
  /** Market contract address */
  marketAddress: `0x${string}`;
  /** User's PT balance in the PT's native decimals (== underlying decimals) */
  ptBalance: bigint;
  /** User's PT balance normalized to 18 decimals (WAD) */
  ptBalanceNormalized: bigint;
  /** USD valuation of the PT position (USDS-equivalent peg × USDS price) */
  valuationUsd: number;
};

export type AllPendleUserAssetsData = {
  /** Total PT balance across all supported markets, normalized to 18 decimals (WAD) */
  total: bigint;
  /** Sum of per-market USD valuations across all supported markets */
  totalUsd: number;
  /** Per-market breakdown — only includes markets we support with a non-zero PT balance */
  markets: PendleMarketUserAsset[];
};

export type AllPendleUserAssetsHook = ReadHook & {
  data: AllPendleUserAssetsData;
  /** Markets whose balance is unknown: absent from `data.markets`, but not known to be empty. */
  unreadMarkets: `0x${string}`[];
  /** Whether the user holds PT in any market; undefined until that is known. */
  hasPosition: boolean | undefined;
};
