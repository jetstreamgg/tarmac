import { usePsmLiquidity } from '@/hooks';
import { math } from '@/utils';

/** A token the L2 PSM3 pays out on a savings swap. */
export type PsmLiquidityToken = 'USDS' | 'USDC' | 'sUSDS';

/** Why an L2 savings swap can't go out: the PSM3 holds less of the output token than the swap pays. */
export type PsmLiquidityBlock = {
  /** The output token the PSM3 is short of. */
  symbol: PsmLiquidityToken;
  /** How much of it the PSM3 holds, in that token's own units. */
  available: bigint;
  decimals: number;
  /** The other withdraw destination, when the PSM3 holds enough of it to cover the same amount. */
  alternative?: 'USDS' | 'USDC';
};

export type PsmLiquidityGate = {
  /** Set when the swap's output exceeds the PSM3 balance of the output token. */
  block?: PsmLiquidityBlock;
  /** False until the output token's balance has answered — the gate holds the confirm until then. */
  ready: boolean;
};

const LIQUIDITY_KEY = { USDS: 'usds', USDC: 'usdc', sUSDS: 'susds' } as const;

/**
 * Can the L2 PSM3 pay out this savings swap right now?
 *
 * An L2 withdraw swaps sUSDS out for USDS or USDC, and an L2 supply swaps the
 * other way; either reverts (`SafeERC20/transfer-failed`) when the PSM3 holds
 * less of the output token than the swap pays. Convert guards the same thing in
 * `usePsmConversion`.
 *
 * `required` is in the output token's own units (USDC is 6 decimals), so it is
 * compared to that token's balance directly. The alternative is the other
 * withdraw destination, offered only when its balance covers the same amount;
 * a supply has none, since both origins pay out sUSDS.
 */
export function usePsmLiquidityGate({
  enabled,
  output,
  required
}: {
  /** L2 only: off mainnet the PSM3 reads have no address and the gate stays open. */
  enabled: boolean;
  output: PsmLiquidityToken;
  /** What the swap pays out, in the output token's own units. */
  required: bigint;
}): PsmLiquidityGate {
  const { data: liquidity } = usePsmLiquidity();
  if (!enabled) return { ready: true };

  const pool = liquidity?.[LIQUIDITY_KEY[output]];
  if (!pool) return { ready: false };
  if (required <= pool.value) return { ready: true };

  const other = output === 'USDS' ? 'USDC' : output === 'USDC' ? 'USDS' : undefined;
  const otherPool = other && liquidity?.[LIQUIDITY_KEY[other]];
  const otherCovers =
    !!otherPool && math.scaleToBaseDecimals(required, pool.decimals, otherPool.decimals) <= otherPool.value;

  return {
    ready: true,
    block: {
      symbol: output,
      available: pool.value,
      decimals: pool.decimals,
      alternative: otherCovers ? other : undefined
    }
  };
}
