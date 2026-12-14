import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClaimableReward, ClaimScope } from '../types';

const USER = '0x1111111111111111111111111111111111111111';
const USDS = '0xdC035D45d973E3EC169d2276DDab16f1e407384F';
const SKY = '0x56072C95FAA701256059aa122697B133aDEd9279';
const MARKET_A = '0xaAaA000000000000000000000000000000000001';
const MARKET_B = '0xbBbB000000000000000000000000000000000002';
const DISTRIBUTOR = '0x33305665f69B4642D1275f4Ce81c23651674D21C';

type Claim = {
  tokenAddress: string;
  tokenSymbol: string;
  tokenDecimals: number;
  totalAccrued: bigint;
  claimable: bigint;
  formattedClaimable: string;
  proof: string[];
  marketAddresses: string[];
};

const usds: Claim = {
  tokenAddress: USDS,
  tokenSymbol: 'USDS',
  tokenDecimals: 18,
  totalAccrued: 20n * 10n ** 18n,
  claimable: 15n * 10n ** 18n,
  formattedClaimable: '15.00',
  proof: ['0xaa', '0xbb'],
  marketAddresses: [MARKET_A]
};
const sky: Claim = {
  tokenAddress: SKY,
  tokenSymbol: 'SKY',
  tokenDecimals: 18,
  totalAccrued: 40n * 10n ** 18n,
  claimable: 40n * 10n ** 18n,
  formattedClaimable: '40.00',
  proof: ['0xcc'],
  marketAddresses: [MARKET_B]
};

const h = vi.hoisted(() => ({
  claims: [] as unknown[],
  status: 'ready' as 'loading' | 'ready' | 'unavailable',
  address: undefined as string | undefined,
  chainId: 1,
  enabledSeen: [] as (boolean | undefined)[],
  mutate: vi.fn(),
  prices: undefined as Record<string, { price: string }> | undefined,
  pricesLoading: false
}));

vi.mock('wagmi', () => ({
  useChainId: () => h.chainId,
  useConnection: () => ({ address: h.address })
}));

vi.mock('@/hooks', () => ({
  usePendleRewardClaims: ({ enabled }: { enabled?: boolean } = {}) => {
    h.enabledSeen.push(enabled);
    return { data: h.claims, status: h.status, mutate: h.mutate };
  },
  usePrices: () => ({ data: h.prices, isLoading: h.pricesLoading }),
  // Real getWriteContractCall is an identity cast — mirror it so the test asserts on the args.
  getWriteContractCall: (params: unknown) => params
}));

vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));

import { pendleAdapter, useMarkPendleRewardsClaimed, usePendleClaimStatus } from './pendleAdapter';

const claimable = (scope: ClaimScope) => renderHook(() => pendleAdapter.useClaimable(scope)).result.current;
const callsFor = (selected: ClaimableReward[]) =>
  renderHook(() => pendleAdapter.useClaimCalls(selected)).result.current;

describe('pendleAdapter (APP-717)', () => {
  afterEach(() => {
    h.claims = [];
    h.status = 'ready';
    h.address = undefined;
    h.chainId = 1;
    h.enabledSeen = [];
    h.prices = undefined;
    h.pricesLoading = false;
    h.mutate.mockClear();
  });

  describe('useClaimable', () => {
    it('normalizes each reward token, valued through the price feed', () => {
      h.claims = [usds, sky];
      h.prices = { USDS: { price: '1' } };

      const { rewards, isLoading } = claimable({ kind: 'pendle' });

      expect(isLoading).toBe(false);
      expect(rewards).toHaveLength(2);
      expect(rewards[0]).toMatchObject({
        id: `pendle:${USDS.toLowerCase()}`,
        source: 'pendle',
        tokenSymbol: 'USDS',
        formattedAmount: '15.00',
        amount: 15,
        amountUsd: 15,
        tokenAddress: USDS,
        chainId: 1
      });
      // No price for SKY: no dollar value rather than a guess.
      expect(rewards[1].amountUsd).toBe(0);
    });

    it('narrows to one token, one market, and joins the "all" scope', () => {
      h.claims = [usds, sky];

      expect(claimable({ kind: 'all' }).rewards).toHaveLength(2);
      expect(
        claimable({ kind: 'pendle-token', tokenAddress: SKY.toLowerCase() as `0x${string}` }).rewards.map(
          r => r.tokenSymbol
        )
      ).toEqual(['SKY']);
      expect(
        claimable({ kind: 'pendle-market', marketAddress: MARKET_A.toLowerCase() }).rewards.map(
          r => r.tokenSymbol
        )
      ).toEqual(['USDS']);
    });

    it('stays out of the other sources’ scopes: no rewards, no reads, never loading', () => {
      h.claims = [usds];
      h.status = 'loading';
      h.pricesLoading = true;

      const merkl = claimable({ kind: 'merkl' });
      expect(merkl.rewards).toEqual([]);
      // A Merkl or farm claim must not wait on Pendle.
      expect(merkl.isLoading).toBe(false);
      expect(h.enabledSeen).toEqual([false]);
      h.status = 'ready';

      expect(claimable({ kind: 'vault', vaultAddress: MARKET_A }).rewards).toEqual([]);
      expect(claimable({ kind: 'sky-rewards' }).rewards).toEqual([]);
      expect(claimable({ kind: 'stake', index: 0n }).rewards).toEqual([]);
    });

    it('reports loading while the claim is being prepared', () => {
      h.status = 'loading';
      expect(claimable({ kind: 'pendle' }).isLoading).toBe(true);
    });

    it('reports loading until prices land, so the dollar value is never a premature zero', () => {
      h.claims = [usds];
      h.pricesLoading = true;
      expect(claimable({ kind: 'pendle' }).isLoading).toBe(true);
    });

    it('reads its own scopes off Ethereum, so a wallet on an L2 is offered the claim', () => {
      h.chainId = 8453;
      h.claims = [usds];

      const result = claimable({ kind: 'pendle-market', marketAddress: MARKET_A });

      expect(result.rewards.map(reward => reward.tokenSymbol)).toEqual(['USDS']);
      expect(h.enabledSeen.every(enabled => enabled === true)).toBe(true);
    });

    it('stays out of the shared "all" scope off Ethereum and skips the reads there', () => {
      h.chainId = 8453;
      h.claims = [usds];
      h.status = 'loading';

      const result = claimable({ kind: 'all' });

      expect(result.rewards).toEqual([]);
      expect(result.isLoading).toBe(false);
      expect(h.enabledSeen.every(enabled => enabled === false)).toBe(true);
    });
  });

  describe('useClaimCalls', () => {
    const select = (scope: ClaimScope = { kind: 'pendle' }) => claimable(scope).rewards;

    it('builds one claim for every selected token, paying the connected wallet', () => {
      h.claims = [usds, sky];
      h.address = USER;

      const { calls, prepared } = callsFor(select());

      expect(prepared).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        to: DISTRIBUTOR,
        functionName: 'claim',
        // The lifetime accrued totals, not the claimable amounts: the distributor nets off what it has paid.
        args: [USER, [USDS, SKY], [usds.totalAccrued, sky.totalAccrued], [usds.proof, sky.proof]]
      });
    });

    it('claims only the selected token', () => {
      h.claims = [usds, sky];
      h.address = USER;

      const { calls } = callsFor(select({ kind: 'pendle-token', tokenAddress: SKY as `0x${string}` }));

      expect(calls[0]).toMatchObject({ args: [USER, [SKY], [sky.totalAccrued], [sky.proof]] });
    });

    it('ignores other sources’ rewards that share the token address', () => {
      h.claims = [usds];
      h.address = USER;
      const merklReward = { ...select()[0], id: USDS, source: 'merkl' } as ClaimableReward;

      expect(callsFor([merklReward])).toEqual({ calls: [], prepared: false });
    });

    it('prepares nothing off Ethereum: the claim is only built on the chain that sends it', () => {
      h.claims = [usds];
      h.address = USER;
      const selected = select();

      h.chainId = 8453;
      expect(callsFor(selected)).toEqual({ calls: [], prepared: false });
    });

    it('prepares nothing without a wallet, a selection, or a usable proof', () => {
      h.claims = [usds];
      const selected = select();
      expect(callsFor(selected).prepared).toBe(false);

      h.address = USER;
      expect(callsFor([]).prepared).toBe(false);

      h.status = 'unavailable';
      expect(callsFor(selected)).toEqual({ calls: [], prepared: false });
    });
  });

  it('refresh refetches without marking anything claimed, whatever the caller passes it', () => {
    const { refresh } = claimable({ kind: 'pendle' });
    (refresh as (...args: unknown[]) => void)('0xtxhash');
    expect(h.mutate).toHaveBeenCalledWith();
  });

  it('useMarkPendleRewardsClaimed records the claimed tokens with the refresh', () => {
    h.claims = [usds, sky];
    const rewards = claimable({ kind: 'pendle' }).rewards;
    h.mutate.mockClear();

    renderHook(() => useMarkPendleRewardsClaimed()).result.current([rewards[0]]);

    expect(h.mutate).toHaveBeenCalledWith([USDS]);
  });

  it('usePendleClaimStatus passes the status through on any chain', () => {
    h.status = 'unavailable';
    expect(renderHook(() => usePendleClaimStatus()).result.current).toBe('unavailable');
    expect(h.enabledSeen).not.toContain(false);

    h.chainId = 8453;
    h.enabledSeen = [];
    h.status = 'ready';
    expect(renderHook(() => usePendleClaimStatus()).result.current).toBe('ready');
    expect(h.enabledSeen).not.toContain(false);
  });
});
