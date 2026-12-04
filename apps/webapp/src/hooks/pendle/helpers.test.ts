import { describe, expect, it } from 'vitest';
import {
  getPendleRateBreakdown,
  isMarketMatured,
  maturedPendleMarketName,
  parsePendleBoost
} from './helpers';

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

  describe('parsePendleBoost', () => {
    const MARKET = '0x50d24456ed009a1461a159a2b4dcd12adfe6a60b';
    const USDS = '0xdc035d45d973e3ec169d2276ddab16f1e407384f';
    // The campaign as /v1/portal-campaigns lists it.
    const campaign = {
      chainId: 1,
      marketAddress: MARKET,
      receiverType: 'PT_BUYERS',
      tokens: [{ chainId: 1, address: USDS, amount: 15000 }],
      epochStart: '2026-12-03T00:00:00.000Z',
      epochEnd: '2026-12-10T00:00:00.000Z',
      apr: 0.015
    };

    it('reads the rate, reward token and window of a PT buyer campaign', () => {
      expect(parsePendleBoost([campaign], MARKET.toUpperCase().replace('0X', '0x'))).toEqual({
        apr: 0.015,
        rewardSymbol: 'USDS',
        startsAt: 1796256000,
        endsAt: 1796860800
      });
    });

    it('ignores campaigns for other markets and other receivers', () => {
      expect(parsePendleBoost([{ ...campaign, marketAddress: '0xabc' }], MARKET)).toBeUndefined();
      expect(parsePendleBoost([{ ...campaign, receiverType: 'YT_HOLDERS' }], MARKET)).toBeUndefined();
      expect(parsePendleBoost([], MARKET)).toBeUndefined();
    });

    it('ignores a campaign with no rate yet, a bad window or an unknown reward token', () => {
      expect(parsePendleBoost([{ ...campaign, apr: null }], MARKET)).toBeUndefined();
      expect(parsePendleBoost([{ ...campaign, apr: 0 }], MARKET)).toBeUndefined();
      expect(parsePendleBoost([{ ...campaign, epochEnd: 'soon' }], MARKET)).toBeUndefined();
      expect(
        parsePendleBoost(
          [{ ...campaign, tokens: [{ chainId: 1, address: '0x0000000000000000000000000000000000000001' }] }],
          MARKET
        )
      ).toBeUndefined();
    });
  });

  describe('getPendleRateBreakdown', () => {
    const boost = { apr: 0.015, rewardSymbol: 'USDS', startsAt: 1_000, endsAt: 2_000 };
    const market = { expiry: 5_000 };

    it('adds the boost to the fixed rate inside the campaign window', () => {
      const breakdown = getPendleRateBreakdown(market, boost, 0.036, 1_500_000);
      expect(breakdown?.fixedApy).toBe(0.036);
      expect(breakdown?.boostApr).toBe(0.015);
      expect(breakdown?.netRate).toBeCloseTo(0.051);
      expect(breakdown?.rewardSymbol).toBe('USDS');
    });

    it('starts at startsAt and stops at endsAt', () => {
      expect(getPendleRateBreakdown(market, boost, 0.036, 999_000)).toBeUndefined();
      expect(getPendleRateBreakdown(market, boost, 0.036, 1_000_000)).toBeDefined();
      expect(getPendleRateBreakdown(market, boost, 0.036, 1_999_000)).toBeDefined();
      expect(getPendleRateBreakdown(market, boost, 0.036, 2_000_000)).toBeUndefined();
    });

    it('is undefined for a market with no boost', () => {
      expect(getPendleRateBreakdown(market, undefined, 0.036, 1_500_000)).toBeUndefined();
    });

    it('is undefined without a fixed rate to add the boost to', () => {
      expect(getPendleRateBreakdown(market, boost, undefined, 1_500_000)).toBeUndefined();
      expect(getPendleRateBreakdown(market, boost, 0, 1_500_000)).toBeUndefined();
    });

    it('is undefined once the market has matured, even inside the window', () => {
      expect(getPendleRateBreakdown({ expiry: 1_200 }, boost, 0.036, 1_500_000)).toBeUndefined();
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
