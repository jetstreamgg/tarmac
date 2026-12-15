/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { keepPreviousData } from '@tanstack/react-query';
import { parseUnits } from 'viem';

vi.mock('wagmi', () => ({
  useChainId: () => 1
}));

vi.mock('./useReadStUsdsProxy', () => ({
  useReadStUsdsProxy: vi.fn()
}));

import { useReadStUsdsProxy } from './useReadStUsdsProxy';
import { useStUsdsPreviewWithdraw } from './useStUsdsPreviewWithdraw';

const mockRead = useReadStUsdsProxy as unknown as ReturnType<typeof vi.fn>;

describe('useStUsdsPreviewWithdraw', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRead.mockReturnValue({
      data: parseUnits('95', 18),
      isLoading: false,
      error: null,
      refetch: vi.fn()
    });
  });

  it('keeps the previous preview across an amount re-key (no isLoading pulse on live-max drift)', () => {
    // The stUSDS form derives a Max withdraw amount from the live max, which
    // drifts ~15s on a Curve-backed withdraw; each drift re-keys this read.
    // Without a placeholder, every re-key drops `data` and pulses `isLoading`
    // for a round trip — greying out Confirm from the review screen (APP-507).
    renderHook(() => useStUsdsPreviewWithdraw(parseUnits('100', 18)));

    expect(mockRead).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ placeholderData: keepPreviousData })
      })
    );
  });

  it('disables the read at a zero amount', () => {
    renderHook(() => useStUsdsPreviewWithdraw(0n));

    expect(mockRead).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ enabled: false })
      })
    );
  });

  it('scales the placeholder to the new amount, so the protocol price does not jump', () => {
    const read = (data: bigint, isPlaceholderData: boolean) => ({
      data,
      isPlaceholderData,
      isLoading: false,
      error: null,
      refetch: vi.fn()
    });
    mockRead.mockReturnValue(read(parseUnits('950', 18), false));
    const { result, rerender } = renderHook(({ assets }) => useStUsdsPreviewWithdraw(assets), {
      initialProps: { assets: parseUnits('1000', 18) }
    });
    expect(result.current.data).toBe(parseUnits('950', 18));

    // New amount, read still pending: react-query hands back the previous shares.
    mockRead.mockReturnValue(read(parseUnits('950', 18), true));
    rerender({ assets: parseUnits('100', 18) });
    expect(result.current.data).toBe(parseUnits('95', 18));

    mockRead.mockReturnValue(read(parseUnits('95.1', 18), false));
    rerender({ assets: parseUnits('100', 18) });
    expect(result.current.data).toBe(parseUnits('95.1', 18));
  });
});
