import { describe, expect, it } from 'vitest';
import { getPendleRateBreakdown, isMarketMatured, maturedPendleMarketName } from './helpers';

describe('pendle helpers', () => {
  describe('isMarketMatured', () => {
    it('returns false when expiry is in the future', () => {
      const now = Math.floor(Date.now() / 1000);
      expect(isMarketMatured(now + 60_000)).toBe(false);
    });

    it('returns true when expiry is in the past', () => {
      const now = Math.floor(Date.now() / 1000);
      expect(isMarketMatured(now - 60_000)).toBe(true);
    });
  });

  describe('getPendleRateBreakdown', () => {
    const boost = { apr: 0.015, rewardSymbol: 'USDS', startsAt: 1_000, endsAt: 2_000 };
    const market = { boost, expiry: 5_000 };

    it('adds the boost to the fixed rate inside the campaign window', () => {
      const breakdown = getPendleRateBreakdown(market, 0.036, 1_500_000);
      expect(breakdown?.fixedApy).toBe(0.036);
      expect(breakdown?.boostApr).toBe(0.015);
      expect(breakdown?.netRate).toBeCloseTo(0.051);
      expect(breakdown?.rewardSymbol).toBe('USDS');
    });

    it('starts at startsAt and stops at endsAt', () => {
      expect(getPendleRateBreakdown(market, 0.036, 999_000)).toBeUndefined();
      expect(getPendleRateBreakdown(market, 0.036, 1_000_000)).toBeDefined();
      expect(getPendleRateBreakdown(market, 0.036, 1_999_000)).toBeDefined();
      expect(getPendleRateBreakdown(market, 0.036, 2_000_000)).toBeUndefined();
    });

    it('is undefined for a market with no boost', () => {
      expect(getPendleRateBreakdown({ expiry: 5_000 }, 0.036, 1_500_000)).toBeUndefined();
    });

    it('is undefined without a fixed rate to add the boost to', () => {
      expect(getPendleRateBreakdown(market, undefined, 1_500_000)).toBeUndefined();
      expect(getPendleRateBreakdown(market, 0, 1_500_000)).toBeUndefined();
    });

    it('is undefined once the market has matured, even inside the window', () => {
      expect(getPendleRateBreakdown({ boost, expiry: 1_200 }, 0.036, 1_500_000)).toBeUndefined();
    });
  });

  describe('maturedPendleMarketName', () => {
    it('appends the UTC maturity month to the product name', () => {
      expect(maturedPendleMarketName({ name: 'Fixed Yield', expiry: 1795651200 })).toBe(
        'Fixed Yield · Nov 2026'
      );
    });
  });
});
