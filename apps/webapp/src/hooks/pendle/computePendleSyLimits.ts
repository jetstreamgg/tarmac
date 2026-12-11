import { maxUint256, parseUnits } from 'viem';
import { math, WAD } from '@/utils';
import { sharesToAssets } from '../vaults/sharesToAssets';

const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/**
 * Raw reads behind {@link computePendleSyLimits}: the SY's rate limiter
 * (PendleRateLimiter) and the SY itself. Share amounts are SY shares, which
 * for an ERC-4626 SY are 1:1 with the wrapped vault token (sUSDS).
 */
export type PendleSyLimitsInput = {
  /** `isRateLimited(sy)`: when false the limiter ignores this SY's burns. */
  isRateLimited: boolean;
  /** `availableBurn(sy)`: SY shares the per-token meter still lets out. */
  availableBurn: bigint;
  /** `availableBurn(address(0))`: 18-decimal USD left on the meter shared by every limited SY. */
  aggregateAvailableBurn: bigint;
  /** The price registry's `tokenPrice(sy)`, 18-decimal USD per share. Zero keeps the SY off the shared meter. */
  syPrice: bigint;
  /** `burnQuota(sy, wallet)`: shares this wallet may burn outside both meters. */
  burnQuota: bigint;
  /** `getRateLimitData(sy).capacity`: shares the per-token meter lets out per window. */
  burnCapacity: bigint;
  /** `getRateLimitData(sy).burnDecayWindow`: seconds a used-up meter takes to refill. */
  burnWindowSeconds: number;
  /** The SY's `supplyCap()`; max uint256 means uncapped. */
  supplyCap: bigint;
  /** The SY's `totalSupply()`. */
  totalSupply: bigint;
  /** The SY's `exchangeRate()`: assets (USDS) per share, 1e18-scaled. */
  exchangeRate: bigint;
};

export type PendleSyLimits = {
  /**
   * The burn rate limit, or `undefined` when burns aren't limited. `maxPt` is
   * the most PT that can be sold or claimed right now: both flows end by
   * burning SY, and one burn over the limit reverts whole. `rateAssets` per
   * `windowSeconds` is the configured rate, in the vault's asset, for stating
   * the limit.
   */
  withdraw?: { maxPt: bigint; rateAssets: bigint; windowSeconds: number };
  /**
   * Room left under the SY's supply cap, as SY shares (the vault token) and as
   * the vault's asset, with the cap itself in the vault's asset, or `undefined`
   * when the SY is uncapped.
   */
  maxSupply?: { shares: bigint; assets: bigint; capAssets: bigint };
};

/**
 * Pure mapping from the SY's rate-limiter and supply-cap reads to the amounts
 * the Pendle forms may let through.
 *
 * The burn limit is stated in PT by valuing every PT at one asset
 * (`shares × exchangeRate`). That is exact for a matured claim, where a PT
 * redeems for `1 / index` shares and the index is never below the SY's
 * exchange rate. Before maturity a PT sells for less than one asset, so the
 * figure sits below the true limit by the PT's discount: the form never lets
 * through a sell the limiter would refuse.
 */
export function computePendleSyLimits({
  isRateLimited,
  availableBurn,
  aggregateAvailableBurn,
  syPrice,
  burnQuota,
  burnCapacity,
  burnWindowSeconds,
  supplyCap,
  totalSupply,
  exchangeRate
}: PendleSyLimitsInput): PendleSyLimits {
  const limits: PendleSyLimits = {};

  if (isRateLimited) {
    const metered =
      syPrice > 0n ? min(availableBurn, (aggregateAvailableBurn * WAD) / syPrice) : availableBurn;
    limits.withdraw = {
      maxPt: sharesToAssets(burnQuota + metered, exchangeRate),
      rateAssets: sharesToAssets(burnCapacity, exchangeRate),
      windowSeconds: burnWindowSeconds
    };
  }

  if (supplyCap !== maxUint256) {
    const shares = supplyCap > totalSupply ? supplyCap - totalSupply : 0n;
    limits.maxSupply = {
      shares,
      assets: sharesToAssets(shares, exchangeRate),
      capAssets: sharesToAssets(supplyCap, exchangeRate)
    };
  }

  return limits;
}

/**
 * What one PT costs in the vault's asset at the market's implied rate, 1e18-scaled,
 * or `undefined` without a rate. Never above one asset.
 */
export function pendlePtPrice(impliedApy: number | undefined, daysToMaturity: number): bigint | undefined {
  if (impliedApy === undefined || !Number.isFinite(impliedApy) || impliedApy <= -1) return undefined;
  const price = Math.min(1, (1 + impliedApy) ** (-Math.max(0, daysToMaturity) / 365));
  return parseUnits(price.toFixed(18), 18);
}

/**
 * The most PT a supply may return under the supply cap, or `undefined` when
 * the SY is uncapped.
 *
 * A supply can mint more SY than the deposit: when Pendle fills part of it
 * from a limit order, the maker's side is deposited into the same SY. Deposit
 * and maker together never mint more SY than the PT returned is worth, so a
 * supply fits the cap whenever its PT, each at one asset, fits the room left.
 */
export function maxPendleSupplyPt(
  limits: PendleSyLimits | undefined,
  pt: { decimals: number; assetDecimals: number }
): bigint | undefined {
  if (!limits?.maxSupply) return undefined;
  return math.scaleToBaseDecimals(limits.maxSupply.assets, pt.assetDecimals, pt.decimals);
}

/**
 * The supply cap as an amount of the chosen input token, or `undefined` when
 * the SY is uncapped. The vault token mints shares 1:1; anything else is
 * treated as the vault's asset at par (USDS and DAI are; USDC arrives through
 * an aggregator within a few basis points of it).
 *
 * With `ptPrice` the figure is what buys the PT of {@link maxPendleSupplyPt}:
 * the room left, less the PT's discount and a 0.5% margin. A limit-order fill
 * can price PT at the implied rate itself, and that rate moves between its
 * read and the order, so the bare price would sit right on the cap.
 */
export function maxPendleSupplyInput(
  limits: PendleSyLimits | undefined,
  input: { isVaultToken: boolean; decimals: number; assetDecimals: number; ptPrice?: bigint }
): bigint | undefined {
  if (!limits?.maxSupply) return undefined;
  const room = input.isVaultToken
    ? limits.maxSupply.shares
    : math.scaleToBaseDecimals(limits.maxSupply.assets, input.assetDecimals, input.decimals);
  return input.ptPrice === undefined ? room : (room * input.ptPrice * 995n) / (WAD * 1000n);
}
