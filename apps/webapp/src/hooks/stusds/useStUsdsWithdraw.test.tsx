/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useStUsdsWithdraw } from './useStUsdsWithdraw';

vi.mock('wagmi', () => ({
  useConnection: vi.fn(),
  useChainId: vi.fn()
}));

vi.mock('./useStUsdsData', () => ({
  useStUsdsData: vi.fn()
}));

vi.mock('../shared/useTransactionFlow', () => ({
  useTransactionFlow: vi.fn()
}));

import { useConnection, useChainId } from 'wagmi';
import { useStUsdsData } from './useStUsdsData';
import { useTransactionFlow } from '../shared/useTransactionFlow';

describe('useStUsdsWithdraw', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    (useConnection as ReturnType<typeof vi.fn>).mockReturnValue({
      address: '0x0000000000000000000000000000000000000001',
      isConnected: true
    });

    (useChainId as ReturnType<typeof vi.fn>).mockReturnValue(1);

    (useTransactionFlow as ReturnType<typeof vi.fn>).mockReturnValue({
      error: null,
      isLoading: false,
      execute: vi.fn(),
      prepared: false,
      currentCallIndex: 0,
      reset: vi.fn()
    });
  });

  it('disables max withdraw when buffered liquidity is below full-share assets', () => {
    (useStUsdsData as ReturnType<typeof vi.fn>).mockReturnValue({
      data: {
        userStUsdsBalance: 10n,
        userSuppliedUsds: 100n,
        userMaxWithdrawBuffered: 50n
      }
    });

    renderHook(() =>
      useStUsdsWithdraw({
        amount: 50n,
        max: true,
        enabled: true
      })
    );

    const calls = (useTransactionFlow as ReturnType<typeof vi.fn>).mock.calls;
    const lastCall = calls[calls.length - 1]?.[0];
    expect(lastCall?.enabled).toBe(false);
  });

  it('enables max withdraw when buffered liquidity covers full-share assets', () => {
    (useStUsdsData as ReturnType<typeof vi.fn>).mockReturnValue({
      data: {
        userStUsdsBalance: 10n,
        userSuppliedUsds: 100n,
        userMaxWithdrawBuffered: 150n
      }
    });

    renderHook(() =>
      useStUsdsWithdraw({
        amount: 100n,
        max: true,
        enabled: true
      })
    );

    const calls = (useTransactionFlow as ReturnType<typeof vi.fn>).mock.calls;
    const lastCall = calls[calls.length - 1]?.[0];
    expect(lastCall?.enabled).toBe(true);
  });

  it('sends one call, carrying a gas limit only when one is given', () => {
    (useStUsdsData as ReturnType<typeof vi.fn>).mockReturnValue({
      data: {
        userStUsdsBalance: 10n,
        userSuppliedUsds: 100n,
        userMaxWithdrawBuffered: 150n
      }
    });
    const lastCalls = () => {
      const calls = (useTransactionFlow as ReturnType<typeof vi.fn>).mock.calls;
      return calls[calls.length - 1]?.[0].calls;
    };

    renderHook(() => useStUsdsWithdraw({ amount: 100n, enabled: true }));
    expect(lastCalls()).toHaveLength(1);
    expect(lastCalls()[0].functionName).toBe('withdraw');
    expect(lastCalls()[0]).not.toHaveProperty('gas');

    renderHook(() => useStUsdsWithdraw({ amount: 100n, enabled: true, gas: 500_000n }));
    expect(lastCalls()[0].gas).toBe(500_000n);
  });
});
