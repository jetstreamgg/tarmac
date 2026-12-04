import { formatUnits } from 'viem';
import { mainnet } from 'viem/chains';
import { formatBigInt, isTestnetId } from '@/utils';
import { TOKENS } from '../tokens/tokens.constants';
import type {
  PendleBoostConfig,
  PendleClaimableReward,
  PendleMarketConfig,
  PendleMerkleProofResultRaw,
  PendleMerkleRewardEntryRaw,
  PendleRewardClaim,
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
 * priced yet, or one paid only in tokens the app does not know.
 *
 * The campaign renews weekly, so the list can hold more than one window for a
 * market. The one running now wins, then the next to start, then the last to
 * have ended; `getPendleRateBreakdown` decides whether it is shown.
 */
export function parsePendleBoost(
  campaigns: PendlePortalCampaignRaw[],
  marketAddress: string,
  nowMs: number = Date.now()
): PendleBoostConfig | undefined {
  const market = marketAddress.toLowerCase();
  const nowSec = Math.floor(nowMs / 1000);
  const boosts: PendleBoostConfig[] = [];
  for (const campaign of campaigns) {
    if (campaign.receiverType !== 'PT_BUYERS' || campaign.marketAddress?.toLowerCase() !== market) continue;
    if (campaign.status !== undefined && campaign.status !== 'READY') continue;
    if (typeof campaign.apr !== 'number' || !Number.isFinite(campaign.apr) || campaign.apr <= 0) continue;
    const startsAt = Math.floor(Date.parse(campaign.epochStart) / 1000);
    const endsAt = Math.floor(Date.parse(campaign.epochEnd) / 1000);
    // A campaign can pay several tokens; the boost is labelled with the first one the app knows.
    const rewardSymbol = campaign.tokens?.map(token => mainnetToken(token.address)?.symbol).find(Boolean);
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || !rewardSymbol) continue;
    boosts.push({ apr: campaign.apr, rewardSymbol, startsAt, endsAt });
  }
  const byStart = boosts.sort((a, b) => a.startsAt - b.startsAt);
  return (
    byStart.find(boost => nowSec >= boost.startsAt && nowSec < boost.endsAt) ??
    byStart.find(boost => boost.startsAt > nowSec) ??
    byStart.at(-1)
  );
}

/** An app-known token by its mainnet address. */
function mainnetToken(address: string | undefined) {
  if (!address) return undefined;
  const lower = address.toLowerCase();
  return Object.values(TOKENS).find(token => token.address[mainnet.id]?.toLowerCase() === lower);
}

/**
 * The boost rewards a wallet can claim for a market, one per reward token,
 * from Pendle's merkle rewards list: the paid-out, unclaimed windows earned by
 * PT held in that market. Rewards other positions earned there (LP, YT) are
 * left out, as are tokens the app does not know and anything still accruing.
 */
export function parsePendleClaimableRewards(
  entries: PendleMerkleRewardEntryRaw[],
  marketAddress: string
): PendleClaimableReward[] {
  const assetId = `${mainnet.id}-${marketAddress.toLowerCase()}`;
  const totals = new Map<string, { symbol: string; address: `0x${string}`; decimals: number; raw: bigint }>();
  for (const entry of entries) {
    // `chainId` is the chain the reward is paid on, which can differ from the market's.
    if (entry.chainId !== mainnet.id || entry.assetId?.toLowerCase() !== assetId) continue;
    const token = mainnetToken(entry.token);
    if (!token) continue;
    const decimals = typeof token.decimals === 'number' ? token.decimals : (token.decimals[mainnet.id] ?? 18);
    for (const row of entry.claimable ?? []) {
      if (row.source?.position !== 'PT' || !/^\d+$/.test(row.amount)) continue;
      const total = totals.get(token.symbol) ?? {
        symbol: token.symbol,
        address: token.address[mainnet.id] as `0x${string}`,
        decimals,
        raw: 0n
      };
      total.raw += BigInt(row.amount);
      totals.set(token.symbol, total);
    }
  }
  return (
    Array.from(totals.values())
      .filter(total => total.raw > 0n)
      .map(total => ({
        tokenSymbol: total.symbol,
        tokenAddress: total.address,
        tokenDecimals: total.decimals,
        amount: parseFloat(formatUnits(total.raw, total.decimals)),
        formattedAmount: formatBigInt(total.raw, { unit: total.decimals, maxDecimals: 2 })
      }))
      // Largest first, so callers that show one token show the same one each time.
      .sort((a, b) => b.amount - a.amount || a.tokenSymbol.localeCompare(b.tokenSymbol))
  );
}

/**
 * What a wallet can claim from Pendle's distributor right now, one entry per
 * reward token (APP-717): the tokens its PT earned in the app's markets
 * (`rewardsByMarket`, from the merkle rewards list) that the distributor's
 * proof covers and has not fully paid out.
 *
 * `claimedByToken` is the distributor's own `claimed(token, user)`, keyed by
 * lower-case token address. A token missing from it is left out: without the
 * paid-out figure the claimable amount is unknown.
 */
export function buildPendleRewardClaims(
  rewardsByMarket: Record<string, PendleClaimableReward[]>,
  proofResult: PendleMerkleProofResultRaw,
  claimedByToken: Record<string, bigint>
): PendleRewardClaim[] {
  const proofByToken = new Map((proofResult.proof ?? []).map(entry => [entry.token.toLowerCase(), entry]));
  const claims = new Map<string, PendleRewardClaim>();
  for (const [marketAddress, rewards] of Object.entries(rewardsByMarket)) {
    for (const reward of rewards) {
      const key = reward.tokenAddress.toLowerCase();
      const existing = claims.get(key);
      if (existing) {
        existing.marketAddresses.push(marketAddress);
        continue;
      }
      const proof = proofByToken.get(key);
      const claimed = claimedByToken[key];
      if (!proof || claimed === undefined || !/^\d+$/.test(proof.accruedAmount)) continue;
      const totalAccrued = BigInt(proof.accruedAmount);
      if (totalAccrued <= claimed) continue;
      const claimable = totalAccrued - claimed;
      claims.set(key, {
        tokenAddress: reward.tokenAddress,
        tokenSymbol: reward.tokenSymbol,
        tokenDecimals: reward.tokenDecimals,
        totalAccrued,
        claimable,
        formattedClaimable: formatBigInt(claimable, { unit: reward.tokenDecimals, maxDecimals: 2 }),
        proof: proof.proof as `0x${string}`[],
        marketAddresses: [marketAddress]
      });
    }
  }
  // Largest first, like the per-market list.
  return Array.from(claims.values()).sort(
    (a, b) =>
      parseFloat(formatUnits(b.claimable, b.tokenDecimals)) -
        parseFloat(formatUnits(a.claimable, a.tokenDecimals)) || a.tokenSymbol.localeCompare(b.tokenSymbol)
  );
}

/** How long a reward token stays hidden after the app claims it. */
export const PENDLE_RECENT_CLAIM_MS = 5 * 60 * 1000;

/**
 * Drops the reward tokens the app claimed in the last few minutes (APP-717).
 *
 * The amount comes from the distributor's `claimed` figure, so it normally
 * drops to zero on the first read after a claim. This covers the read that
 * lags or fails: the old figure would offer the reward again, and a second
 * claim would spend gas to be paid nothing. Merkl's list has the same guard,
 * from a claim timestamp its distributor stores; Pendle's stores none, so the
 * app keeps its own.
 *
 * `claimedAt` is keyed by lower-case token address, in epoch milliseconds.
 */
export function withoutRecentlyClaimed(
  claims: PendleRewardClaim[],
  claimedAt: Record<string, number> | undefined,
  nowMs: number
): PendleRewardClaim[] {
  if (!claimedAt) return claims;
  const kept = claims.filter(claim => {
    const at = claimedAt[claim.tokenAddress.toLowerCase()];
    return at === undefined || nowMs - at >= PENDLE_RECENT_CLAIM_MS;
  });
  return kept.length === claims.length ? claims : kept;
}

/**
 * Whether a wallet's boost rewards can be claimed from the app, from the three
 * reads behind `usePendleRewardClaims` (APP-717). A read that is still out
 * gives `loading`; one that failed with nothing to show for it, or reads that
 * do not add up to a claim that would go through, give `unavailable`, and the
 * caller falls back to the link to Pendle.
 *
 * A read counts as failed only while it has no data: a failed background
 * refetch keeps the claim it already had.
 */
export function resolvePendleRewardClaims({
  rewardsByMarket,
  listFailed,
  proof,
  merkleRoot,
  claimedByToken
}: {
  /** Pendle's rewards list for the app's markets; undefined until it resolves. */
  rewardsByMarket: Record<string, PendleClaimableReward[]> | undefined;
  listFailed: boolean;
  /** The proof read: the distributor's entry once resolved (null when the wallet has none). */
  proof: { result: PendleMerkleProofResultRaw | null | undefined; failed: boolean };
  /** The distributor's own root: undefined while reading, null when the read failed. */
  merkleRoot: string | null | undefined;
  /** The distributor's `claimed` per lower-case token: undefined while reading; a token whose read failed is missing. */
  claimedByToken: Record<string, bigint> | undefined;
}): { data: PendleRewardClaim[]; status: 'loading' | 'ready' | 'unavailable' } {
  const unavailable = { data: [], status: 'unavailable' as const };
  const loading = { data: [], status: 'loading' as const };

  if (!rewardsByMarket) return listFailed ? unavailable : loading;
  const tokens = new Set(
    Object.values(rewardsByMarket).flatMap(rewards =>
      rewards.map(reward => reward.tokenAddress.toLowerCase())
    )
  );
  // Nothing earned in the app's markets: nothing to claim, and no proof needed to say so.
  if (tokens.size === 0) return { data: [], status: 'ready' };

  if (proof.result === undefined) return proof.failed ? unavailable : loading;
  if (merkleRoot === undefined || claimedByToken === undefined) return loading;
  // A proof only verifies against the root it was built for.
  if (!proof.result || !merkleRoot || merkleRoot.toLowerCase() !== proof.result.merkleRoot?.toLowerCase()) {
    return unavailable;
  }
  // Every listed token needs its proof and its paid-out figure. Without either
  // the amount is unknown, and dropping the token would read as "nothing to claim".
  const proven = new Set((proof.result.proof ?? []).map(entry => entry.token.toLowerCase()));
  for (const token of tokens) {
    if (!proven.has(token) || claimedByToken[token] === undefined) return unavailable;
  }
  return { data: buildPendleRewardClaims(rewardsByMarket, proof.result, claimedByToken), status: 'ready' };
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
