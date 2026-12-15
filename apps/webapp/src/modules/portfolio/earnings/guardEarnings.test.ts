import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock('@/modules/sentry/reportError', () => ({ reportError: h.reportError }));

import { FAILED_EARNINGS, guardEarnings, resetReportedEarningsFailures } from './guardEarnings';

describe('guardEarnings', () => {
  beforeEach(() => {
    h.reportError.mockClear();
    resetReportedEarningsFailures();
  });

  it('returns the computed value untouched and reports nothing', () => {
    expect(guardEarnings('savings', () => 42, 0)).toBe(42);
    expect(h.reportError).not.toHaveBeenCalled();
  });

  it('returns the fallback and reports the error with its source when the calculation throws', () => {
    const error = new TypeError('no market');
    const result = guardEarnings(
      'merkl',
      () => {
        throw error;
      },
      FAILED_EARNINGS
    );

    expect(result).toEqual({
      totalEarned: { status: 'notAvailable', reason: 'reconciliation-failed' },
      earnedThisMonth: { status: 'notAvailable', reason: 'reconciliation-failed' }
    });
    expect(h.reportError).toHaveBeenCalledTimes(1);
    expect(h.reportError).toHaveBeenCalledWith(error, {
      module: 'portfolio',
      flow: 'earnings',
      action: 'merkl'
    });
  });

  it('reports a repeated failure once per source, and again for a new source or message', () => {
    const fail = (message: string) => () => {
      throw new Error(message);
    };

    guardEarnings('stusds', fail('repeat'), null);
    guardEarnings('stusds', fail('repeat'), null);
    expect(h.reportError).toHaveBeenCalledTimes(1);

    guardEarnings('savings', fail('repeat'), null);
    guardEarnings('stusds', fail('other'), null);
    expect(h.reportError).toHaveBeenCalledTimes(3);
  });
});
