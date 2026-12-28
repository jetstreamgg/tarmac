import { mainnet } from 'wagmi/chains';
import { TENDERLY_CHAIN_ID } from '../constants';
import { PENDLE_API_BASE_URL } from './constants';
import type {
  PendleConvertRequest,
  PendleConvertResponseRaw,
  PendleDashboardChainPositionsRaw,
  PendleDashboardPositionsResponseRaw,
  PendleMarketSummaryRaw,
  PendleMarketsAllResponseRaw,
  PendlePnlGainedPositionRaw,
  PendlePnlGainedPositionsResponseRaw,
  PendlePnlTransactionRaw,
  PendleMerkleProofResponseRaw,
  PendleMerkleProofResultRaw,
  PendleMerkleRewardEntryRaw,
  PendleMerkleRewardsResponseRaw,
  PendlePnlTransactionsResponseRaw,
  PendlePortalCampaignRaw
} from './pendle';

/**
 * Pendle's API does not serve Tenderly fork chain IDs. When running on a fork,
 * we hit the real mainnet API for quote calldata; the resulting tx still
 * executes on the fork because Tenderly mirrors mainnet state.
 */
function resolveApiChainId(chainId: number): number {
  if (chainId === TENDERLY_CHAIN_ID) return mainnet.id;
  return chainId;
}

/**
 * POST /v3/sdk/{chainId}/convert
 *
 * Throws on non-2xx response or empty `routes` array. The caller is responsible
 * for the security pipeline (selector allowlist, decode + cross-check, override
 * matrix). This function only handles transport.
 */
export async function fetchPendleConvert(
  chainId: number,
  body: PendleConvertRequest
): Promise<PendleConvertResponseRaw> {
  const apiChainId = resolveApiChainId(chainId);
  const url = `${PENDLE_API_BASE_URL}/v3/sdk/${apiChainId}/convert`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    let detail = '';
    try {
      detail = JSON.stringify(await response.json());
    } catch {
      // ignore
    }
    throw new Error(`Pendle /convert ${response.status}: ${detail}`);
  }

  const json = (await response.json()) as PendleConvertResponseRaw;
  if (!json.routes || json.routes.length === 0) {
    throw new Error('Pendle /convert returned no routes');
  }
  return json;
}

/**
 * GET /v2/markets/all?ids=<chainId>-<marketAddress>[,<chainId>-<marketAddress>...]
 *
 * Returns headline market data (implied APY, TVL). PENDLE_MARKETS holds the
 * static configuration (expiry, token addresses); this endpoint supplies the
 * volatile display values that aren't easily readable on-chain.
 */
export async function fetchPendleMarketsByIds(
  chainId: number,
  marketAddresses: `0x${string}`[]
): Promise<PendleMarketSummaryRaw[]> {
  if (marketAddresses.length === 0) return [];
  const apiChainId = resolveApiChainId(chainId);
  const ids = marketAddresses.map(a => `${apiChainId}-${a.toLowerCase()}`).join(',');
  const url = `${PENDLE_API_BASE_URL}/v2/markets/all?ids=${ids}`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Pendle /markets/all ${response.status}`);
  }
  const json = (await response.json()) as PendleMarketsAllResponseRaw;
  return json.results || [];
}

/**
 * How long the boost campaigns request may take before it is abandoned. The
 * market stats query waits on it, so this is the longest a hung request can
 * hold up the Fixed Yield rate; past it the stats load without a boost. Five
 * seconds matches the app's other optional request (the indexer progress
 * check) and is well above the call's usual sub-second response.
 */
const PORTAL_CAMPAIGNS_TIMEOUT_MS = 5_000;

/**
 * GET /v1/portal-campaigns?chainId=<id>&marketAddress=<market>
 *
 * Partner incentive campaigns on one market that are funded and distributing
 * (1 compute unit). The source of the PT buyer boost (APP-717); callers narrow
 * to the `PT_BUYERS` type. A campaign awaiting funds is not listed, so a boost
 * appears here a little after Pendle's own app starts showing it.
 */
export async function fetchPendlePortalCampaigns(
  chainId: number,
  marketAddress: string
): Promise<PendlePortalCampaignRaw[]> {
  const apiChainId = resolveApiChainId(chainId);
  const url = `${PENDLE_API_BASE_URL}/v1/portal-campaigns?chainId=${apiChainId}&marketAddress=${marketAddress.toLowerCase()}`;

  const response = await fetch(url, { signal: AbortSignal.timeout(PORTAL_CAMPAIGNS_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`Pendle /portal-campaigns ${response.status}`);
  }
  const json = (await response.json()) as PendlePortalCampaignRaw[];
  return Array.isArray(json) ? json : [];
}

/**
 * GET /v2/dashboard/merkle-rewards/{user}
 *
 * A wallet's merkle-distributed rewards across every Pendle market and chain,
 * one entry per market and reward token (4 compute units). The source of the
 * claimable boost rewards (APP-717): Pendle pays the PT buyer campaign weekly
 * through its own distributor, and a paid-out window is listed under
 * `claimable` until the wallet claims it on Pendle's dashboard. Amounts only:
 * the proof a claim needs comes from a separate endpoint the app does not use.
 */
export async function fetchPendleMerkleRewards(
  userAddress: `0x${string}`
): Promise<PendleMerkleRewardEntryRaw[]> {
  const url = `${PENDLE_API_BASE_URL}/v2/dashboard/merkle-rewards/${userAddress.toLowerCase()}`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Pendle /dashboard/merkle-rewards ${response.status}`);
  }
  const json = (await response.json()) as PendleMerkleRewardsResponseRaw;
  return Array.isArray(json.rewards) ? json.rewards : [];
}

/**
 * How long to wait for the merkle proof before giving up. A request that never
 * answers would leave the claim on `loading`, with neither the reward nor the
 * link to Pendle shown; past this the callers fall back to the link.
 */
const MERKLE_PROOF_TIMEOUT_MS = 5_000;

/**
 * GET /v2/merkle/{user}/proof?generateVerifyData=false
 *
 * The proofs a wallet needs to claim its merkle-distributed rewards, one entry
 * per distributor (one per chain): each reward token's lifetime accrued amount
 * and the proof for it, built against the entry's `merkleRoot`. The amounts
 * are cumulative, so what a claim pays is the accrued amount less what the
 * distributor has already paid the wallet.
 */
export async function fetchPendleMerkleProof(
  userAddress: `0x${string}`
): Promise<PendleMerkleProofResultRaw[]> {
  const url = `${PENDLE_API_BASE_URL}/v2/merkle/${userAddress.toLowerCase()}/proof?generateVerifyData=false`;

  const response = await fetch(url, { signal: AbortSignal.timeout(MERKLE_PROOF_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`Pendle /merkle/proof ${response.status}`);
  }
  const json = (await response.json()) as PendleMerkleProofResponseRaw;
  return Array.isArray(json.results) ? json.results : [];
}

/**
 * GET /v1/pnl/transactions?user=<u>&chainId=<id>&limit=<n>
 *
 * Returns every PnL-affecting action the user has performed across every
 * Pendle market on the chain (mintPy, buyPt, sellPt, redeemPy, …). The single
 * unfiltered call is Pendle's "recommended way to fetch data" and is the only
 * endpoint we use for history — one request, flat 8 compute units, regardless
 * of how many markets we care about. Callers filter client-side to the
 * markets we support and the actions we surface.
 *
 * Docs: https://api-v2.pendle.finance/core/docs#tag/pnl/get/v1/pnl/transactions
 * (operationId TransactionsController_getTransactions, 8 compute units).
 *
 * Cache: limit defaults to the API's max (1000). Pagination via `skip` is
 * unimplemented — no expected user has >1000 PnL events; revisit if a real
 * user hits the cap.
 *
 * Lag: the PnL feed lags chain tip by ~20s empirically (n=2, May 2026 —
 * Pendle's docs claim "few minutes" but the observed lag is much tighter).
 * Fresh trades appear only after the indexer catches up; PendleWidgetPane
 * fires a delayed refresh after tx success to surface the new row.
 */
export async function fetchPendlePnlTransactionsForUser(
  userAddress: `0x${string}`,
  { chainId = mainnet.id, limit = 1000 }: { chainId?: number; limit?: number } = {}
): Promise<PendlePnlTransactionRaw[]> {
  const apiChainId = resolveApiChainId(chainId);
  const params = new URLSearchParams({
    user: userAddress.toLowerCase(),
    chainId: String(apiChainId),
    limit: String(limit)
  });
  const url = `${PENDLE_API_BASE_URL}/v1/pnl/transactions?${params.toString()}`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Pendle /pnl/transactions ${response.status}`);
  }
  const json = (await response.json()) as PendlePnlTransactionsResponseRaw;
  return json.results || [];
}

/**
 * GET /v1/pnl/gained/{user}/positions
 *
 * Lifetime per-market PnL summary (netGain, totalSpent) across the user's
 * whole activity in each market. No query params on purpose: the endpoint
 * IGNORES chainId (verified live 2026-08-19 — four chains came back with the
 * param set), so callers must filter on each position's `chainId` field.
 */
export async function fetchPendlePnlGainedPositions(
  userAddress: `0x${string}`
): Promise<PendlePnlGainedPositionRaw[]> {
  const url = `${PENDLE_API_BASE_URL}/v1/pnl/gained/${userAddress.toLowerCase()}/positions`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Pendle /pnl/gained ${response.status}`);
  }
  const json = (await response.json()) as PendlePnlGainedPositionsResponseRaw;
  return json.positions || [];
}

/**
 * GET /v1/dashboard/positions/database/{user}
 *
 * Current holdings per market, grouped by chain, with USD `valuation` computed
 * server-side — the current-value source for the mark-to-market earnings
 * figure. Chosen over /v1/prices/assets, which would need our own
 * balance × price math.
 */
export async function fetchPendleDashboardPositions(
  userAddress: `0x${string}`
): Promise<PendleDashboardChainPositionsRaw[]> {
  const url = `${PENDLE_API_BASE_URL}/v1/dashboard/positions/database/${userAddress.toLowerCase()}`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Pendle /dashboard/positions ${response.status}`);
  }
  const json = (await response.json()) as PendleDashboardPositionsResponseRaw;
  return json.positions || [];
}
