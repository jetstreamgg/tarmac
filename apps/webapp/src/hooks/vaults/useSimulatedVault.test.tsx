import { describe, expect, it, vi } from 'vitest';
import { WagmiWrapper } from '../../../test/hooks';
import { renderHook, waitFor } from '@testing-library/react';
import { useSimulatedVault } from './useSimulatedVault';
import { parseEther } from 'viem';

// The hook rates liquidation risk against the live market price. Pin it, so the
// expected risk level doesn't move with the market or with the price API's latency.
// The 304.88 MKR / 120,000 debt position below liquidates near $492, so $1,500 sits
// mid-MEDIUM (HIGH starts under ~$1,230, LOW above ~$1,968).
vi.mock('../prices/usePrices', () => ({
  usePrices: () => ({ data: { MKR: { price: '1500' } }, isLoading: false })
}));

describe('Hook should return error messages for incorrect vault parameters', async () => {
  // TODO: We should move error messages to a constants file for reuse
  const DUST_ERROR = 'Minimum borrow amount is 30,000.00';
  // The hook's ilk/spot/jug/price reads hit a freshly forked vnet cold; testing-library's
  // 1s default routinely lapses before the first response lands (CI and local alike).
  const COLD_READ_TIMEOUT_MS = 30_000;
  const DUST_REPAY_ERROR = 'Debt must be payed off entirely, or left with a minimum of 30,000.00';
  const INSUFFICIENT_COLLATERAL_ERROR = 'Insufficient collateral';

  const wrapper = WagmiWrapper;

  it('shows dust limit error when opening a position and drawing debt', async () => {
    const colAmt = parseEther('100');
    const existingDebtAmt = parseEther('0');
    const newDebtAmt = parseEther('5000');

    const { result } = renderHook(() => useSimulatedVault(colAmt, newDebtAmt, existingDebtAmt), { wrapper });

    await waitFor(
      () => {
        expect(result.current.error).toEqual(new Error(DUST_ERROR));
        return;
      },
      { timeout: COLD_READ_TIMEOUT_MS }
    );
  });

  it('shows dust limit error when repaying some debt', async () => {
    const colAmt = parseEther('100');
    const existingDebtAmt = parseEther('10000');
    const newDebtAmt = parseEther('5000');

    const { result } = renderHook(() => useSimulatedVault(colAmt, newDebtAmt, existingDebtAmt), { wrapper });

    await waitFor(
      () => {
        expect(result.current.error).toEqual(new Error(DUST_REPAY_ERROR));
        return;
      },
      { timeout: COLD_READ_TIMEOUT_MS }
    );
  });

  it('shows insufficient collateral when trying to draw more than the collateral value', async () => {
    const colAmt = parseEther('30');
    const existingDebtAmt = parseEther('0');
    const newDebtAmt = parseEther('200000');

    const { result } = renderHook(() => useSimulatedVault(colAmt, newDebtAmt, existingDebtAmt), { wrapper });

    await waitFor(
      () => {
        expect(result.current.error).toEqual(new Error(INSUFFICIENT_COLLATERAL_ERROR));
        return;
      },
      { timeout: COLD_READ_TIMEOUT_MS }
    );
  });

  it('shows insufficient collateral when trying to draw more than the collateral value from a position with existing debt', async () => {
    const colAmt = parseEther('100');
    const existingDebtAmt = parseEther('30000');
    const newDebtAmt = parseEther('200000');

    const { result } = renderHook(() => useSimulatedVault(colAmt, newDebtAmt, existingDebtAmt), { wrapper });

    await waitFor(
      () => {
        expect(result.current.error).toEqual(new Error(INSUFFICIENT_COLLATERAL_ERROR));
        return;
      },
      { timeout: COLD_READ_TIMEOUT_MS }
    );
  });

  it('can draw a small additional amount of debt from a position with existing debt', async () => {
    const colAmt = parseEther('20');
    const existingDebtAmt = parseEther('30000');
    const newDebtAmt = parseEther('30005');

    const { result } = renderHook(() => useSimulatedVault(colAmt, newDebtAmt, existingDebtAmt), { wrapper });

    await waitFor(
      () => {
        expect(result.current.error).toEqual(null);
        return;
      },
      { timeout: COLD_READ_TIMEOUT_MS }
    );
  });

  it('drawing more debt from a position does not show an error as long as there is enough collateral to cover it', async () => {
    const colAmt = parseEther('304.88');
    const existingDebtAmt = parseEther('119516');
    const newDebtAmt = parseEther('120000');

    const { result } = renderHook(() => useSimulatedVault(colAmt, newDebtAmt, existingDebtAmt), { wrapper });

    await waitFor(
      () => {
        expect(['MEDIUM', 'LOW']).toContain(result.current.data?.riskLevel);
        return;
      },
      { timeout: COLD_READ_TIMEOUT_MS }
    );

    await waitFor(
      () => {
        expect(result.current.error).toEqual(null);
        return;
      },
      { timeout: COLD_READ_TIMEOUT_MS }
    );
  });
});
