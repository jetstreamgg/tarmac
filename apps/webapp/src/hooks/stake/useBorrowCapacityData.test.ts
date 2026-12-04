import { describe, expect, it } from 'vitest';
import { parseEther } from 'viem';
import { calculateBorrowCapacity } from './useBorrowCapacityData';

describe('calculateBorrowCapacity', () => {
  it('reads a zero ceiling with outstanding debt as fully utilized', () => {
    const totalDebt = parseEther('90186641.66');
    expect(calculateBorrowCapacity(0n, totalDebt)).toEqual({
      debtCeiling: 0n,
      totalDebt,
      borrowCapacity: 0n,
      borrowUtilization: 100
    });
  });

  it('reads a zero ceiling with no debt as 0%', () => {
    expect(calculateBorrowCapacity(0n, 0n).borrowUtilization).toBe(0);
  });

  it('computes utilization to two decimals under the ceiling', () => {
    const result = calculateBorrowCapacity(parseEther('300'), parseEther('100'));
    expect(result.borrowUtilization).toBe(33.33);
    expect(result.borrowCapacity).toBe(parseEther('200'));
  });

  it('caps at 100% with no capacity when debt exceeds the ceiling', () => {
    const result = calculateBorrowCapacity(parseEther('100'), parseEther('150'));
    expect(result.borrowUtilization).toBe(100);
    expect(result.borrowCapacity).toBe(0n);
  });
});
