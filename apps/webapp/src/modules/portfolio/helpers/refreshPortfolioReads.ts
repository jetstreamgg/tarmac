import type { QueryClient } from '@tanstack/react-query';

// The caches a position, a total or an idle balance is read from: wagmi's
// single and batched contract reads, native balances, and `useTokenBalances`.
// Earnings are left out: their APIs lag a transaction by minutes, and some
// bill per request.
const ONCHAIN_KEYS = [['readContract'], ['readContracts'], ['balance'], ['token-balances']] as const;

// A load-balanced RPC node can still answer from the block before the receipt,
// so the reads run once more after a short wait.
const TRAIL_MS = 5_000;

/**
 * Re-reads Portfolio's on-chain figures after a transaction, so a position that
 * was just withdrawn leaves the page. The timer hangs off the app-lifetime
 * client, so it is safe across unmounts.
 */
export function refreshPortfolioReads(queryClient: QueryClient) {
  const refresh = () => {
    for (const queryKey of ONCHAIN_KEYS) void queryClient.invalidateQueries({ queryKey: [...queryKey] });
  };
  refresh();
  setTimeout(refresh, TRAIL_MS);
}
