import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EarnProductRow } from '@/hooks';
import { Intent } from '@/lib/enums';

const ALL_EARN_MODULES = ['savings', 'rewards', 'expert', 'vaults', 'fixed'];

const h = vi.hoisted(() => ({
  restricted: [] as string[],
  isGeoLoading: false,
  hasPosition: false as boolean | undefined,
  isPositionsLoading: false,
  rows: [] as unknown[],
  positionRows: [] as unknown[],
  endedRewardPositions: [] as unknown[]
}));

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return { ...actual, useChainId: () => 1, useConnection: () => ({ address: '0x1' }) };
});
vi.mock('@/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks')>();
  return {
    ...actual,
    useEarnMarketplace: () => ({
      rows: h.rows,
      positionRows: h.positionRows,
      endedRewardPositions: h.endedRewardPositions,
      hasPosition: h.hasPosition,
      isPositionsLoading: h.isPositionsLoading
    }),
    usePrices: () => ({ data: { USDS: { price: '1' }, SKY: { price: '0.05' } }, isLoading: false }),
    useTokenBalances: () => ({
      data: [
        { symbol: 'USDS', formatted: '100' },
        { symbol: 'SKY', formatted: '10' }
      ],
      isLoading: false
    }),
    useStakeRewardContracts: () => ({ data: [] }),
    useMultipleRewardsChartInfo: () => ({ data: [] }),
    useHighestRateFromChartData: () => ({ rate: '0.1' })
  };
});
vi.mock('@/modules/geo-config', () => ({
  useGeoConfig: () => ({
    isLoading: h.isGeoLoading,
    isModuleEnabled: (module: string) => !h.isGeoLoading && !h.restricted.includes(module)
  })
}));

const { useWalletDrawerAssets } = await import('./useWalletDrawerAssets');

const venue = (intent: Intent, supplyTokens: string[], value: number) =>
  ({ intent, supplyTokens, rate: { value, formatted: '' } }) as EarnProductRow;

const read = () => {
  const { assets, ...rest } = renderHook(() => useWalletDrawerAssets()).result.current;
  return { bySymbol: Object.fromEntries(assets.map(asset => [asset.symbol, asset])), ...rest };
};

beforeEach(() => {
  h.restricted = ALL_EARN_MODULES;
  h.isGeoLoading = false;
  h.hasPosition = false;
  h.isPositionsLoading = false;
  h.positionRows = [];
  h.endedRewardPositions = [];
  h.rows = [
    venue(Intent.SAVINGS_INTENT, ['USDS', 'USDC'], 0.04),
    venue(Intent.EXPERT_INTENT, ['USDS'], 0.09),
    venue(Intent.VAULTS_INTENT, ['USDT'], 0.05)
  ];
});

describe('useWalletDrawerAssets', () => {
  it('restricts every stablecoin where no Earn product takes supplies, and never SKY', () => {
    const { bySymbol, totalUsd } = read();
    for (const symbol of ['USDS', 'USDC', 'USDT']) {
      expect(bySymbol[symbol]).toMatchObject({ isRestricted: true, canEarn: false, bestRate: undefined });
    }
    expect(bySymbol.SKY).toMatchObject({ isRestricted: false, canEarn: true, bestRate: 0.1 });
    // Restricted balances are still the user's.
    expect(totalUsd).toBe(100.5);
  });

  it('restricts only the tokens left without a venue, quoting the rest of the venues', () => {
    h.restricted = ['expert', 'vaults'];
    const { bySymbol } = read();
    expect(bySymbol.USDS).toMatchObject({ isRestricted: false, canEarn: true, bestRate: 0.04 });
    expect(bySymbol.USDT).toMatchObject({ isRestricted: true, canEarn: false });
  });

  it('restricts nothing for an unrestricted user', () => {
    h.restricted = [];
    const { bySymbol, earnAccess } = read();
    expect(Object.values(bySymbol).some(asset => asset.isRestricted)).toBe(false);
    expect(bySymbol.USDS.bestRate).toBe(0.09);
    expect(earnAccess).toBe('full');
  });

  it('claims no restriction while the region is loading', () => {
    h.isGeoLoading = true;
    const { bySymbol, earnAccess } = read();
    expect(bySymbol.USDS.isRestricted).toBe(false);
    expect(earnAccess).toBe('loading');
  });

  it.each([
    ['holds a position', true, false, 'withdraw-only'],
    ['holds one while other balances load', true, true, 'withdraw-only'],
    ['holds none', false, false, 'view-only'],
    ['has balances still loading', undefined, true, 'loading'],
    ['has a balance that failed to load', undefined, false, undefined]
  ])('when the wallet %s', (_case, hasPosition, isPositionsLoading, expected) => {
    h.hasPosition = hasPosition;
    h.isPositionsLoading = isPositionsLoading;
    expect(read().earnAccess).toBe(expected);
  });

  const listed = {
    ...venue(Intent.SAVINGS_INTENT, ['USDS'], 0.04),
    id: 'savings',
    tokenSymbol: 'USDS',
    networks: [1],
    position: { totalUsd: 10, byChain: { 1: 10 } }
  };
  it.each([
    ['only positions Portfolio lists', true, [listed], [], false],
    ['an ended farm alone', true, [], [{}], true],
    ['an ended farm beside a listed position', true, [listed], [{}], true],
    ['a position without a USD value', true, [], [], true],
    ['no position', false, [], [], false]
  ])('finds an unlisted position for a wallet with %s', (_case, hasPosition, rows, ended, expected) => {
    h.hasPosition = hasPosition;
    h.positionRows = rows;
    h.endedRewardPositions = ended;
    expect(read().hasUnlistedPosition).toBe(expected);
  });
});
