import type { Intent } from '@/lib/enums';
import type { RewardContract } from '../rewards/rewards';
import type { PendleRateBreakdown } from '../pendle/pendle';

/**
 * Risk tier vocabulary from the V2 Figma ("Earn Opportunities" filter pills).
 * TODO(BL-07): tiers are HARDCODED pending the risk-rating source decision
 * (editorial config vs endpoint). Assignments follow the risk sheet Kacper
 * posted on APP-396 (initial draft, 2026-07-20) — see RISK_TIER_BY_PROFILE.
 */
export type EarnRiskTier = 'low' | 'moderate' | 'advanced';

export type EarnProductKind = 'savings' | 'rewards' | 'vault' | 'fixed' | 'stusds';

/**
 * Key into the per-product risk content (tier + description + exposure facts,
 * APP-396). Finer-grained than `EarnProductKind` because products within a
 * family carry different assessments — the Flagship and Risk Capital Morpho
 * vaults sit in different tiers, and each rewards farm names its own reward.
 * 'rewards' is the generic fallback for a reward token without a profile of
 * its own yet. 'stake' is not an Earn product — it is the Stake module's
 * profile, keyed here so the Portfolio's "Earn with Sky" card draws the same
 * risk pill and details as the marketplace products.
 */
export type EarnRiskProfileId =
  | 'savings'
  | 'rewards'
  | 'rewards-sky'
  | 'rewards-spk'
  | 'rewards-grove'
  | 'rewards-cle'
  | 'vault-flagship'
  | 'vault-usdt-savings'
  | 'vault-risk-capital'
  | 'fixed'
  | 'stusds'
  | 'stake';

/**
 * USD-denominated amount aggregated across the active chain family, with a
 * per-chain split where the underlying source provides one (positions always
 * do; some TVL sources only report a global figure).
 */
export type EarnUsdAmount = {
  totalUsd: number;
  byChain?: Record<number, number>;
};

export type EarnRate = {
  /**
   * Decimal fraction (0.045 = 4.50%). Undefined while loading or when the
   * product has no APY (e.g. Chronicle points).
   */
  value?: number;
  /** Display string ('4.50%'), '—' when value is undefined. */
  formatted: string;
};

/**
 * Static, fetch-free identity of an earn product instance — one entry per
 * contract/market. The registry (buildEarnProducts) emits these; the
 * marketplace aggregator decorates them with live data.
 */
export type EarnProductDescriptor = {
  /** Stable identifier, e.g. 'savings', 'rewards-spk', 'vault-sky-0x…', 'fixed-0x…'. */
  id: string;
  kind: EarnProductKind;
  /** Module that owns the product (availability, network override, analytics). */
  intent: Intent;
  name: string;
  /** The product's display-asset symbol (Token column icon). */
  tokenSymbol: string;
  /** Symbols the user can supply into the product ("Supply:" icons, stablecoin filter). */
  supplyTokens: string[];
  risk: EarnRiskTier;
  /** Selects the product's risk tier + details copy (APP-396); `risk` above is derived from it. */
  riskProfile: EarnRiskProfileId;
  /**
   * Chains within the active family the product is live on. Derived from
   * static config (CHAIN_WIDGET_MAP ∩ per-product address maps) — never from
   * fetches, so network badges render before any data arrives.
   */
  networks: number[];
  /** In-app destination, built via the route contract (lib/routes) — never hardcoded. */
  detailPath: string;
  /** Pendle PT maturity (unix seconds); only set for kind 'fixed'. */
  maturity?: number;
  /** Chain-resolved contract identity for data lookups (reward contract, vault, market). */
  address?: `0x${string}`;
};

/** A descriptor decorated with live data — one table row. */
export type EarnProductRow = EarnProductDescriptor & {
  rate: EarnRate;
  /**
   * Fixed Yield only, and only while a boost campaign runs: `rate` is then the
   * net rate, and this splits it into the fixed part and the boost (APP-717).
   */
  rateBreakdown?: PendleRateBreakdown;
  /**
   * Trailing 30-day average rate, averaged over each product's daily historical
   * series (`trailingAverageRate`). Formats to '—' when the product has no
   * historical source data yet — a points farm, a market listed today.
   */
  rate30d: EarnRate;
  tvl?: EarnUsdAmount;
  /**
   * The wallet's position, 0 included. Undefined without a wallet, and for a
   * Fixed Yield market whose balance couldn't be read. Don't rely on that for
   * other products: a failed savings read gives 0.
   */
  position?: EarnUsdAmount;
  /**
   * Set on a wound-down product: a matured Pendle market. Such a row carries
   * no rate or TVL, only the wallet's position, and comes from
   * `EarnMarketplaceResult.maturedRows`, never `rows`.
   */
  status?: 'matured';
  /**
   * Matured rows only: the wallet still holds PT to claim. Set from the raw
   * balance.
   */
  claimable?: boolean;
  /**
   * stUSDS / Risk Capital only: the supplied liquidity is fully lent out
   * (100% utilization), so withdrawals are currently unavailable.
   */
  withdrawalsUnavailable?: boolean;
  isLoading: boolean;
  error: Error | null;
};

/**
 * A deprecated (ended) rewards farm the connected wallet still has USDS in.
 * The marketplace drops deprecated farms from `rows` outright, so — like a
 * matured Pendle market — a position in one has no opportunities row; the
 * Earn page's "Requires action" section lists these instead. `product` is the
 * same registry descriptor a live farm row is built from.
 */
export type EndedRewardPosition = {
  product: EarnProductDescriptor;
  contract: RewardContract;
  balance: bigint;
  /** Farm TVL in USDS from its BA Labs series (latest `totalSupplied`); undefined until it resolves. */
  tvlUsds?: number;
};

export type EarnMarketplaceResult = {
  rows: EarnProductRow[];
  /**
   * Deprecated farms the wallet still holds a balance in, with the farm's
   * TVL. Empty while disconnected. NOT geo-gated, like `rows`.
   */
  endedRewardPositions: EndedRewardPosition[];
  /**
   * Every matured Pendle market in the registry, as `status: 'matured'` rows
   * (position 0 when the wallet holds none). Kept out of `rows` so the
   * opportunities surfaces never list them; the Portfolio folds them into its
   * supplied view and the Earn page's "Requires action" lists the held ones.
   * NOT geo-gated, like `rows`.
   */
  maturedRows: EarnProductRow[];
  /**
   * `rows` then `maturedRows`: every product a wallet can hold a position in.
   * Position surfaces (Portfolio totals, the landing decision) read this, so
   * none has to remember to fold the matured markets in; opportunity surfaces
   * read `rows`.
   */
  positionRows: EarnProductRow[];
  /**
   * Whether the wallet holds any Earn position, on any chain of the family,
   * ended farms and matured markets included. Undefined without a wallet and
   * until every balance that could change the answer has been read.
   */
  hasPosition: boolean | undefined;
  /** True while any row is still loading. Rows fail independently — check per-row error. */
  isLoading: boolean;
  /**
   * True while any source feeding `row.position` is still loading — a strict
   * subset of `isLoading` that excludes rate/TVL/chart history. Consumers that
   * only read positions (the landing sorter) settle on this much earlier than
   * on the full flag.
   */
  isPositionsLoading: boolean;
  /**
   * True when any source feeding `row.position` has errored. A failed source
   * settles as an empty position, indistinguishable from a genuinely empty
   * wallet — consumers that persist or act on the settled totals must skip
   * when this is set. Fixed Yield sets it only when none of its markets could
   * be read: a single unreadable market would otherwise block the landing
   * decision for every wallet. To detect that one, check the row's `position`,
   * or `hasPosition`.
   */
  isPositionsError: boolean;
};
