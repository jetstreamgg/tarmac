import { mainnet } from 'viem/chains';
import { isTestnetId } from '@/utils';
import { TOKENS } from '../tokens/tokens.constants';
import type {
  PendleBoostConfig,
  PendleMarketConfig,
  PendlePortalCampaignRaw,
  PendleRateBreakdown
} from './pendle';

/** Whether a market has matured (expiry timestamp <= now). */
export function isMarketMatured(expiry: number): boolean {
  return Math.floor(Date.now() / 1000) >= expiry;
}

/**
 * The PT buyer campaign Pendle lists for a market, as a boost config, or
 * undefined when there is none we can show: no `PT_BUYERS` campaign, one not
 * priced yet, or one paid in a token the app does not know.
 */
export function parsePendleBoost(
  campaigns: PendlePortalCampaignRaw[],
  marketAddress: string
): PendleBoostConfig | undefined {
  const market = marketAddress.toLowerCase();
  for (const campaign of campaigns) {
    if (campaign.receiverType !== 'PT_BUYERS' || campaign.marketAddress?.toLowerCase() !== market) continue;
    if (typeof campaign.apr !== 'number' || !Number.isFinite(campaign.apr) || campaign.apr <= 0) continue;
    const startsAt = Math.floor(Date.parse(campaign.epochStart) / 1000);
    const endsAt = Math.floor(Date.parse(campaign.epochEnd) / 1000);
    const rewardSymbol = mainnetTokenSymbol(campaign.tokens?.[0]?.address);
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || !rewardSymbol) continue;
    return { apr: campaign.apr, rewardSymbol, startsAt, endsAt };
  }
  return undefined;
}

/** Symbol of an app-known token by its mainnet address. */
function mainnetTokenSymbol(address: string | undefined): string | undefined {
  if (!address) return undefined;
  const lower = address.toLowerCase();
  return Object.values(TOKENS).find(token => token.address[mainnet.id]?.toLowerCase() === lower)?.symbol;
}

/**
 * A market's rate split into its fixed part and an active boost, or undefined
 * when there is nothing to break down: no boost, outside the campaign window,
 * a matured market, or no fixed rate to add it to. Callers fall back to the
 * bare fixed rate then.
 *
 * The net rate adds the boost APR to the fixed APY as-is, which is how the
 * Pendle app arrives at its own "Earns" figure.
 */
export function getPendleRateBreakdown(
  market: Pick<PendleMarketConfig, 'expiry'>,
  boost: PendleBoostConfig | undefined,
  fixedApy: number | undefined,
  nowMs: number = Date.now()
): PendleRateBreakdown | undefined {
  if (!boost || fixedApy === undefined || !Number.isFinite(fixedApy) || fixedApy <= 0) {
    return undefined;
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec < boost.startsAt || nowSec >= boost.endsAt || nowSec >= market.expiry) return undefined;
  return {
    netRate: fixedApy + boost.apr,
    fixedApy,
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
