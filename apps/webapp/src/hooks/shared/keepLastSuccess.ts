import { replaceEqualDeep } from '@tanstack/react-query';

type ReadResult = { status: 'success' | 'failure' };

/**
 * `structuralSharing` for a `useReadContracts` query that allows failures. A
 * failed RPC request doesn't reject such a query: it resolves with `failure`
 * entries, which would replace the good values of the fetch before. This keeps
 * each read's last success instead, as react-query does for a query that
 * rejects. It only ever compares fetches of one query key, so nothing carries
 * over between accounts or chains.
 */
export function keepLastSuccess(previous: unknown, next: unknown): unknown {
  if (!Array.isArray(previous) || !Array.isArray(next)) return next;
  const merged = (next as ReadResult[]).map((result, index) => {
    const last = previous[index] as ReadResult | undefined;
    return result.status === 'failure' && last?.status === 'success' ? last : result;
  });
  return replaceEqualDeep(previous, merged);
}
