import { describe, expect, it } from 'vitest';
import {
  getPendleRateBreakdown,
  isMarketMatured,
  maturedPendleMarketName,
  parsePendleBoost,
  parsePendleClaimableRewards,
  buildPendleRewardClaims,
  resolvePendleRewardClaims,
  withoutRecentlyClaimed,
  PENDLE_RECENT_CLAIM_MS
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

    const NOW = Date.parse('2026-12-04T00:00:00Z');

    it('reads the rate, reward token and window of a PT buyer campaign', () => {
      expect(parsePendleBoost([campaign], MARKET.toUpperCase().replace('0X', '0x'), NOW)).toEqual({
        apr: 0.015,
        rewardSymbol: 'USDS',
        startsAt: 1796256000,
        endsAt: 1796860800
      });
    });

    it('picks the window running now when the weekly campaign is listed more than once', () => {
      const lastWeek = {
        ...campaign,
        epochStart: '2026-11-26T00:00:00.000Z',
        epochEnd: '2026-12-03T00:00:00.000Z'
      };
      const nextWeek = {
        ...campaign,
        apr: 0.02,
        epochStart: '2026-12-10T00:00:00.000Z',
        epochEnd: '2026-12-17T00:00:00.000Z'
      };
      const list = [lastWeek, nextWeek, campaign];
      const at = (iso: string) => parsePendleBoost(list, MARKET, Date.parse(iso));

      expect(at('2026-12-05T12:00:00Z')?.startsAt).toBe(1796256000);
      expect(at('2026-12-11T00:00:00Z')?.apr).toBe(0.02);
      // Past every window: the last one, which getPendleRateBreakdown then hides.
      expect(at('2027-01-01T00:00:00Z')?.endsAt).toBe(Date.parse(nextWeek.epochEnd) / 1000);
    });

    it('skips a campaign that is not ready and reads the first reward token the app knows', () => {
      expect(parsePendleBoost([{ ...campaign, status: 'PAUSED' }], MARKET)).toBeUndefined();
      const unknown = { chainId: 1, address: '0x0000000000000000000000000000000000000001' };
      expect(
        parsePendleBoost([{ ...campaign, tokens: [unknown, ...campaign.tokens] }], MARKET)?.rewardSymbol
      ).toBe('USDS');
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

  describe('parsePendleClaimableRewards', () => {
    const MARKET = '0x50d24456ed009a1461a159a2b4dcd12adfe6a60b';
    const USDS = '0xdc035d45d973e3ec169d2276ddab16f1e407384f';
    const ptRow = (amount: string) => ({ amount, source: { position: 'PT' } });
    // An entry as /v2/dashboard/merkle-rewards lists it.
    const entry = {
      token: USDS,
      chainId: 1,
      assetId: `1-${MARKET}`,
      claimable: [ptRow('12340000000000000000')]
    };

    it('reads the claimable PT rewards of a market in whole tokens', () => {
      expect(parsePendleClaimableRewards([entry], MARKET.toUpperCase().replace('0X', '0x'))).toEqual([
        {
          tokenSymbol: 'USDS',
          tokenAddress: '0xdC035D45d973E3EC169d2276DDab16f1e407384F',
          tokenDecimals: 18,
          amount: 12.34,
          formattedAmount: '12.34'
        }
      ]);
    });

    it('adds up every unclaimed window', () => {
      const twoWeeks = { ...entry, claimable: [ptRow('1000000000000000000'), ptRow('2500000000000000000')] };
      expect(parsePendleClaimableRewards([twoWeeks], MARKET)[0].amount).toBe(3.5);
    });

    it('lists the largest reward first when several tokens are claimable', () => {
      const SKY = '0x56072c95faa701256059aa122697b133aded9279';
      const sky = { ...entry, token: SKY, claimable: [ptRow('1000000000000000')] };
      expect(parsePendleClaimableRewards([sky, entry], MARKET).map(reward => reward.tokenSymbol)).toEqual([
        'USDS',
        'SKY'
      ]);
    });

    it('is empty before the first payout: accruing rewards are not claimable', () => {
      const accruing = { ...entry, claimable: [], unrealized: [ptRow('1879235382398603715')] };
      expect(parsePendleClaimableRewards([accruing], MARKET)).toEqual([]);
    });

    it('leaves out other markets, other positions, unknown tokens and bad amounts', () => {
      const other = '0x0000000000000000000000000000000000000001';
      expect(parsePendleClaimableRewards([{ ...entry, assetId: `1-${other}` }], MARKET)).toEqual([]);
      expect(parsePendleClaimableRewards([{ ...entry, assetId: undefined }], MARKET)).toEqual([]);
      expect(parsePendleClaimableRewards([{ ...entry, token: other }], MARKET)).toEqual([]);
      expect(parsePendleClaimableRewards([{ ...entry, chainId: 42161 }], MARKET)).toEqual([]);
      // Rows with no `source` are other reward kinds ("Pendle rewards"), not the PT boost.
      expect(
        parsePendleClaimableRewards([{ ...entry, claimable: [{ amount: '5000000000000000000' }] }], MARKET)
      ).toEqual([]);
      const lp = { ...entry, claimable: [{ amount: '5000000000000000000', source: { position: 'LP' } }] };
      expect(parsePendleClaimableRewards([lp], MARKET)).toEqual([]);
      expect(parsePendleClaimableRewards([{ ...entry, claimable: [ptRow('1.5')] }], MARKET)).toEqual([]);
      expect(parsePendleClaimableRewards([], MARKET)).toEqual([]);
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

  describe('buildPendleRewardClaims', () => {
    const MARKET_A = '0x50d24456ed009a1461a159a2b4dcd12adfe6a60b';
    const MARKET_B = '0x000000000000000000000000000000000000000b';
    const USDS = '0xdC035D45d973E3EC169d2276DDab16f1e407384F' as const;
    const SKY = '0x56072C95FAA701256059aa122697B133aDEd9279' as const;
    const E18 = 10n ** 18n;
    const listed = (tokenSymbol: string, tokenAddress: `0x${string}`) => ({
      tokenSymbol,
      tokenAddress,
      tokenDecimals: 18,
      amount: 1,
      formattedAmount: '1.00'
    });
    const proofResult = (proof: Array<{ token: string; proof: string[]; accruedAmount: string }>) => ({
      chainId: 1,
      distributorAddress: '0x33305665f69B4642D1275f4Ce81c23651674D21C',
      merkleRoot: '0xroot',
      proof
    });
    const usdsProof = { token: USDS.toLowerCase(), proof: ['0xaa'], accruedAmount: (20n * E18).toString() };

    it('pays the accrued total less what the distributor already paid', () => {
      const claims = buildPendleRewardClaims(
        { [MARKET_A]: [listed('USDS', USDS)] },
        proofResult([usdsProof]),
        {
          [USDS.toLowerCase()]: 5n * E18
        }
      );

      expect(claims).toEqual([
        {
          tokenAddress: USDS,
          tokenSymbol: 'USDS',
          tokenDecimals: 18,
          totalAccrued: 20n * E18,
          claimable: 15n * E18,
          formattedClaimable: '15.00',
          proof: ['0xaa'],
          marketAddresses: [MARKET_A]
        }
      ]);
    });

    it('drops a token that is fully claimed, even while the list still shows it', () => {
      expect(
        buildPendleRewardClaims({ [MARKET_A]: [listed('USDS', USDS)] }, proofResult([usdsProof]), {
          [USDS.toLowerCase()]: 20n * E18
        })
      ).toEqual([]);
    });

    it('leaves out a token with no proof, no claimed read, or a malformed amount', () => {
      const rewards = { [MARKET_A]: [listed('USDS', USDS)] };
      const claimed = { [USDS.toLowerCase()]: 0n };

      expect(buildPendleRewardClaims(rewards, proofResult([]), claimed)).toEqual([]);
      expect(buildPendleRewardClaims(rewards, proofResult([usdsProof]), {})).toEqual([]);
      expect(
        buildPendleRewardClaims(rewards, proofResult([{ ...usdsProof, accruedAmount: '1e18' }]), claimed)
      ).toEqual([]);
    });

    it('ignores proof tokens the app’s markets did not earn', () => {
      const skyProof = { token: SKY, proof: ['0xcc'], accruedAmount: (40n * E18).toString() };
      const claims = buildPendleRewardClaims(
        { [MARKET_A]: [listed('USDS', USDS)] },
        proofResult([usdsProof, skyProof]),
        { [USDS.toLowerCase()]: 0n, [SKY.toLowerCase()]: 0n }
      );

      expect(claims.map(claim => claim.tokenSymbol)).toEqual(['USDS']);
    });

    it('lists one token once across markets, largest claim first', () => {
      const skyProof = { token: SKY, proof: ['0xcc'], accruedAmount: (40n * E18).toString() };
      const claims = buildPendleRewardClaims(
        { [MARKET_A]: [listed('USDS', USDS)], [MARKET_B]: [listed('USDS', USDS), listed('SKY', SKY)] },
        proofResult([usdsProof, skyProof]),
        { [USDS.toLowerCase()]: 0n, [SKY.toLowerCase()]: 0n }
      );

      expect(claims.map(claim => [claim.tokenSymbol, claim.marketAddresses])).toEqual([
        ['SKY', [MARKET_B]],
        ['USDS', [MARKET_A, MARKET_B]]
      ]);
    });
  });

  describe('resolvePendleRewardClaims', () => {
    const MARKET = '0x50d24456ed009a1461a159a2b4dcd12adfe6a60b';
    const USDS = '0xdC035D45d973E3EC169d2276DDab16f1e407384F' as const;
    const E18 = 10n ** 18n;
    const ROOT = '0xAbC0000000000000000000000000000000000000000000000000000000000001';
    const rewardsByMarket = {
      [MARKET]: [
        { tokenSymbol: 'USDS', tokenAddress: USDS, tokenDecimals: 18, amount: 1, formattedAmount: '1.00' }
      ]
    };
    const proofResult = {
      chainId: 1,
      distributorAddress: '0x33305665f69B4642D1275f4Ce81c23651674D21C',
      merkleRoot: ROOT.toLowerCase(),
      proof: [{ token: USDS.toLowerCase(), proof: ['0xaa'], accruedAmount: (20n * E18).toString() }]
    };
    const settled = {
      rewardsByMarket,
      listFailed: false,
      proof: { result: proofResult, failed: false },
      merkleRoot: ROOT,
      claimedByToken: { [USDS.toLowerCase()]: 5n * E18 }
    };
    const status = (overrides: Partial<Parameters<typeof resolvePendleRewardClaims>[0]>) =>
      resolvePendleRewardClaims({ ...settled, ...overrides }).status;

    it('is ready with the claim when the proof matches the distributor’s root', () => {
      const { data, status } = resolvePendleRewardClaims(settled);
      expect(status).toBe('ready');
      expect(data.map(claim => [claim.tokenSymbol, claim.claimable])).toEqual([['USDS', 15n * E18]]);
    });

    it('is ready and empty once everything is claimed', () => {
      expect(
        resolvePendleRewardClaims({ ...settled, claimedByToken: { [USDS.toLowerCase()]: 20n * E18 } })
      ).toEqual({ data: [], status: 'ready' });
    });

    it('is ready and empty with nothing listed, without waiting on a proof', () => {
      expect(
        resolvePendleRewardClaims({
          rewardsByMarket: { [MARKET]: [] },
          listFailed: false,
          proof: { result: undefined, failed: false },
          merkleRoot: undefined,
          claimedByToken: undefined
        })
      ).toEqual({ data: [], status: 'ready' });
    });

    it('is loading while any read is still out', () => {
      expect(status({ rewardsByMarket: undefined })).toBe('loading');
      expect(status({ proof: { result: undefined, failed: false } })).toBe('loading');
      expect(status({ merkleRoot: undefined })).toBe('loading');
      expect(status({ claimedByToken: undefined })).toBe('loading');
    });

    it('is unavailable, not stuck loading, when a read fails with nothing to show', () => {
      expect(status({ rewardsByMarket: undefined, listFailed: true })).toBe('unavailable');
      expect(status({ proof: { result: undefined, failed: true } })).toBe('unavailable');
      expect(status({ merkleRoot: null })).toBe('unavailable');
    });

    it('keeps the claim it has when a background refetch fails', () => {
      expect(status({ proof: { result: proofResult, failed: true } })).toBe('ready');
    });

    it('is unavailable when the wallet has no entry on the distributor', () => {
      expect(status({ proof: { result: null, failed: false } })).toBe('unavailable');
    });

    it('is unavailable when the proof was built for another root', () => {
      expect(status({ merkleRoot: '0x' + '11'.repeat(32) })).toBe('unavailable');
    });

    it('is unavailable when a listed token has no proof or no paid-out figure', () => {
      // Dropping the token instead would read as "nothing to claim".
      expect(status({ proof: { result: { ...proofResult, proof: [] }, failed: false } })).toBe('unavailable');
      expect(status({ claimedByToken: {} })).toBe('unavailable');
    });
  });

  describe('withoutRecentlyClaimed', () => {
    const USDS = '0xdC035D45d973E3EC169d2276DDab16f1e407384F' as const;
    const SKY = '0x56072C95FAA701256059aa122697B133aDEd9279' as const;
    const claim = (tokenSymbol: string, tokenAddress: `0x${string}`) => ({
      tokenAddress,
      tokenSymbol,
      tokenDecimals: 18,
      totalAccrued: 2n,
      claimable: 1n,
      formattedClaimable: '0.00',
      proof: [],
      marketAddresses: []
    });
    const claims = [claim('USDS', USDS), claim('SKY', SKY)];
    const NOW = 1_800_000_000_000;

    it('hides a token the app just claimed, even if the read still offers it', () => {
      const kept = withoutRecentlyClaimed(claims, { [USDS.toLowerCase()]: NOW - 60_000 }, NOW);
      expect(kept.map(c => c.tokenSymbol)).toEqual(['SKY']);
    });

    it('offers it again once the window has passed', () => {
      expect(
        withoutRecentlyClaimed(claims, { [USDS.toLowerCase()]: NOW - PENDLE_RECENT_CLAIM_MS }, NOW)
      ).toBe(claims);
    });

    it('returns the same list when nothing was claimed', () => {
      expect(withoutRecentlyClaimed(claims, undefined, NOW)).toBe(claims);
      expect(withoutRecentlyClaimed(claims, {}, NOW)).toBe(claims);
    });
  });
});
