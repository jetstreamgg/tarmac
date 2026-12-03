import { mainnet } from 'viem/chains';
import { isTestnetId } from '@/utils';
import type { PendleMarketConfig, PendleRateBreakdown } from './pendle';

/** Whether a market has matured (expiry timestamp <= now). */
export function isMarketMatured(expiry: number): boolean {
  return Math.floor(Date.now() / 1000) >= expiry;
}

/**
 * The market's rate split into its fixed part and an active boost, or
 * undefined when there is nothing to break down: no boost configured, outside
 * the campaign window, a matured market, or no fixed rate to add it to.
 * Callers fall back to the bare fixed rate then.
 *
 * The net rate adds the boost APR to the fixed APY as-is, which is how the
 * Pendle app arrives at its own "Earns" figure.
 */
export function getPendleRateBreakdown(
  market: Pick<PendleMarketConfig, 'boost' | 'expiry'>,
  impliedApy: number | undefined,
  nowMs: number = Date.now()
): PendleRateBreakdown | undefined {
  const { boost } = market;
  if (!boost || impliedApy === undefined || !Number.isFinite(impliedApy) || impliedApy <= 0) {
    return undefined;
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec < boost.startsAt || nowSec >= boost.endsAt || nowSec >= market.expiry) return undefined;
  return {
    netRate: impliedApy + boost.apr,
    fixedApy: impliedApy,
    boostApr: boost.apr,
    rewardSymbol: boost.rewardSymbol
  };
}

const maturityMonthFormatter = new Intl.DateTimeFormat('en-GB', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC'
});

/**
 * Display name for a matured market ("Fixed Yield · Nov 2026"). Markets share
 * one product name, so the maturity tells a matured position apart from the
 * live market that succeeded it.
 */
export function maturedPendleMarketName(market: Pick<PendleMarketConfig, 'name' | 'expiry'>): string {
  return `${market.name} · ${maturityMonthFormatter.format(new Date(market.expiry * 1000))}`;
}

/**
 * Pendle markets exist only on Ethereum mainnet (or its testnet forks in dev),
 * so pendle transactions must be signed there. Reads stay pinned to mainnet in
 * the pendle hooks regardless of the connected chain.
 */
export function isPendleChain(chainId: number): boolean {
  return isTestnetId(chainId) || chainId === mainnet.id;
}

/**
 * Display name for a Pendle aggregator. Pendle's API returns the route
 * source in SCREAMING_SNAKE_CASE (e.g. "KYBERSWAP"); we render it with
 * canonical brand casing wherever the aggregator badge surfaces (the
 * SupplyWithdraw overview and the matured-redeem overview both use this).
 * Unknown values pass through unchanged so a future aggregator addition
 * still renders something sensible.
 */
export function formatPendleAggregatorName(raw: string): string {
  const known: Record<string, string> = {
    KYBERSWAP: 'KyberSwap',
    ODOS: 'Odos',
    OKX: 'OKX',
    PARASWAP: 'Paraswap'
  };
  return known[raw.toUpperCase()] ?? raw;
}
