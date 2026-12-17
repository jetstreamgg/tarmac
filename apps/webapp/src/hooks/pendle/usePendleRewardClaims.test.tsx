import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOT_RETRY_INTERVAL_MS, ROOT_RETRY_LIMIT, usePendleRewardClaims } from './usePendleRewardClaims';

const USER = '0x1111111111111111111111111111111111111111';
const USDS = '0xdC035D45d973E3EC169d2276DDab16f1e407384F';
const MARKET = '0x50d24456ed009a1461a159a2b4dcd12adfe6a60b';
const DISTRIBUTOR = '0x33305665f69B4642D1275f4Ce81c23651674D21C';
const OLD_ROOT = '0x0000000000000000000000000000000000000000000000000000000000000001';
const NEW_ROOT = '0x0000000000000000000000000000000000000000000000000000000000000002';

const h = vi.hoisted(() => ({
  proofRoot: '',
  chainRoot: '',
  refetchProof: vi.fn(),
  refetchReads: vi.fn()
}));

vi.mock('wagmi', () => ({
  useChainId: () => 1,
  useChains: () => [{ id: 1 }],
  useConnection: () => ({ address: USER }),
  useReadContracts: () => ({
    data: [
      { status: 'success', result: h.chainRoot },
      { status: 'success', result: 0n }
    ],
    error: null,
    refetch: h.refetchReads
  })
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: [
      {
        chainId: 1,
        distributorAddress: DISTRIBUTOR,
        merkleRoot: h.proofRoot,
        proof: [{ token: USDS, proof: ['0xaa'], accruedAmount: '5000000000000000000' }]
      }
    ],
    error: null,
    refetch: h.refetchProof
  })
}));

vi.mock('./usePendleClaimableRewards', () => ({
  usePendleClaimableRewards: () => ({
    data: {
      [MARKET]: [
        { tokenSymbol: 'USDS', tokenAddress: USDS, tokenDecimals: 18, amount: 5, formattedAmount: '5.00' }
      ]
    },
    isError: false
  })
}));

describe('usePendleRewardClaims root retry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.proofRoot = OLD_ROOT;
    h.chainRoot = OLD_ROOT;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('does not refetch while the proof matches the distributor root', () => {
    const { result } = renderHook(() => usePendleRewardClaims());
    vi.advanceTimersByTime(ROOT_RETRY_INTERVAL_MS * 3);

    expect(result.current.status).toBe('ready');
    expect(h.refetchProof).not.toHaveBeenCalled();
    expect(h.refetchReads).not.toHaveBeenCalled();
  });

  it('refetches at once on a mismatch, then every interval until the roots agree', () => {
    h.chainRoot = NEW_ROOT;
    const { result, rerender } = renderHook(() => usePendleRewardClaims());

    expect(result.current.status).toBe('unavailable');
    expect(h.refetchProof).toHaveBeenCalledTimes(1);
    expect(h.refetchReads).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(ROOT_RETRY_INTERVAL_MS * 2);
    expect(h.refetchProof).toHaveBeenCalledTimes(3);

    h.proofRoot = NEW_ROOT;
    rerender();
    expect(result.current.status).toBe('ready');

    vi.advanceTimersByTime(ROOT_RETRY_INTERVAL_MS * 3);
    expect(h.refetchProof).toHaveBeenCalledTimes(3);
    expect(h.refetchReads).toHaveBeenCalledTimes(3);
  });

  it('gives up after the retry limit', () => {
    h.chainRoot = NEW_ROOT;
    renderHook(() => usePendleRewardClaims());

    vi.advanceTimersByTime(ROOT_RETRY_INTERVAL_MS * (ROOT_RETRY_LIMIT + 5));
    expect(h.refetchProof).toHaveBeenCalledTimes(ROOT_RETRY_LIMIT);
    expect(h.refetchReads).toHaveBeenCalledTimes(ROOT_RETRY_LIMIT);
  });
});
