import { renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Intent } from '@/lib/enums';
import { AnalyticsFlowProvider } from '@/modules/analytics/context/AnalyticsFlowContext';
import { SWITCH_BLOCKED, usePortfolioPositionActions } from './usePortfolioPositionActions';
import type { SuppliedPosition } from '../helpers/suppliedView';

type ModalOptions = { onSuccess?: () => void };

const h = vi.hoisted(() => ({
  modalOptions: {} as Record<string, ModalOptions>,
  openSavingsSupply: vi.fn(),
  openSavingsWithdraw: vi.fn(),
  openStUsdsSupply: vi.fn(),
  openStUsdsWithdraw: vi.fn(),
  openVaultSupply: vi.fn(),
  openVaultWithdraw: vi.fn(),
  openPendleSupply: vi.fn(),
  openPendleWithdraw: vi.fn(),
  // Far-future expiry so the market reads as active; the maturity test flips it.
  pendleMarket: { name: 'PT-sUSDS', slug: 'pt-susds', marketAddress: '0x9C5', expiry: 4102444800 },
  openRewardsSupply: vi.fn(),
  openRewardsWithdraw: vi.fn(),
  chainId: 1,
  // Production-shaped chain list by default; the dev-build test adds the fork.
  chains: [{ id: 1 }, { id: 8453 }, { id: 10 }] as { id: number }[],
  // Geo modules disabled for the region; empty = unrestricted (the default).
  geoDisabledModules: new Set<string>(),
  canSwitchChain: true,
  switchChainAsync: vi.fn(),
  setIsAutoSwitching: vi.fn(),
  setAutoSwitchIntent: vi.fn()
}));

vi.mock('posthog-js/react', async () => {
  const posthog = (await import('posthog-js')).default;
  return { usePostHog: () => posthog };
});

vi.mock('wagmi', () => ({
  useChainId: () => h.chainId,
  useConnection: () => ({ address: undefined }),
  useChains: () => h.chains,
  useSwitchChain: () => ({ switchChainAsync: h.switchChainAsync })
}));

vi.mock('@/modules/geo-config/hooks/useGeoConfig', () => ({
  useGeoConfig: () => ({ isModuleEnabled: (moduleId: string) => !h.geoDisabledModules.has(moduleId) })
}));

vi.mock('@/modules/ui/context/NetworkSwitchContext', () => ({
  useNetworkSwitch: () => ({
    setIsAutoSwitching: h.setIsAutoSwitching,
    setAutoSwitchIntent: h.setAutoSwitchIntent,
    canSwitchChain: h.canSwitchChain
  })
}));

vi.mock('@/hooks', () => ({
  TOKENS: { cle: { symbol: 'CLE' } },
  VAULTS: [
    {
      provider: 'morpho',
      name: 'USDC Risk Capital',
      vaultAddress: { 1: '0xABC' },
      assetToken: { symbol: 'USDC' }
    }
  ],
  getPendleMarketByAddress: (address: string) =>
    address.toLowerCase() === h.pendleMarket.marketAddress.toLowerCase() ? h.pendleMarket : undefined,
  isMarketMatured: (expiry: number) => expiry * 1000 <= Date.now(),
  // Farms live on mainnet only, like the real registry.
  useAvailableTokenRewardContractsForChains: () => (chainId: number) =>
    chainId === 1
      ? [
          {
            contractAddress: '0xFA12',
            chainId: 1,
            name: 'With: USDS Get: SPK',
            supplyToken: { symbol: 'USDS' },
            rewardToken: { symbol: 'SPK' }
          },
          {
            contractAddress: '0xC1E0',
            chainId: 1,
            name: 'Chronicle Points',
            supplyToken: { symbol: 'USDS' },
            rewardToken: { symbol: 'CLE' }
          }
        ]
      : []
}));

vi.mock('@/modules/savings/hooks/useSavingsModal', () => ({
  useSavingsModal: (options: ModalOptions) => {
    h.modalOptions.useSavingsModal = options;
    return { openSupply: h.openSavingsSupply, openWithdraw: h.openSavingsWithdraw };
  }
}));

vi.mock('@/modules/stusds/hooks/useStUsdsModal', () => ({
  useStUsdsModal: (options: ModalOptions) => {
    h.modalOptions.useStUsdsModal = options;
    return { openSupply: h.openStUsdsSupply, openWithdraw: h.openStUsdsWithdraw };
  }
}));

vi.mock('@/modules/morpho/hooks/useVaultModal', () => ({
  useVaultModal: (options: ModalOptions) => {
    h.modalOptions.useVaultModal = options;
    return { openSupply: h.openVaultSupply, openWithdraw: h.openVaultWithdraw };
  }
}));

vi.mock('@/modules/pendle/hooks/usePendleModal', () => ({
  usePendleModal: (options: ModalOptions) => {
    h.modalOptions.usePendleModal = options;
    return { openSupply: h.openPendleSupply, openWithdraw: h.openPendleWithdraw };
  }
}));

vi.mock('@/modules/rewards/hooks/useRewardsModal', () => ({
  useRewardsModal: (options: ModalOptions) => {
    h.modalOptions.useRewardsModal = options;
    return { openSupply: h.openRewardsSupply, openWithdraw: h.openRewardsWithdraw };
  }
}));

const KIND_INTENT: Record<SuppliedPosition['kind'], Intent> = {
  savings: Intent.SAVINGS_INTENT,
  rewards: Intent.REWARDS_INTENT,
  vault: Intent.VAULTS_INTENT,
  fixed: Intent.FIXED_INTENT,
  stusds: Intent.EXPERT_INTENT
};

const position = (
  kind: SuppliedPosition['kind'],
  over: Partial<SuppliedPosition> = {}
): SuppliedPosition => ({
  id: kind,
  rowId: over.id ?? kind,
  name: kind,
  tokenSymbol: 'USDS',
  kind,
  intent: KIND_INTENT[kind],
  amountUsd: 100,
  rate: 0.05,
  rateLoading: false,
  color: '#000',
  hoverColor: '#000',
  share: 1,
  detailPath: `/earn/${kind}`,
  chainId: 1,
  multichain: false,
  ...over
});

const queryClient = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <AnalyticsFlowProvider>{children}</AnalyticsFlowProvider>
  </QueryClientProvider>
);

describe('usePortfolioPositionActions', () => {
  beforeEach(() => {
    h.openSavingsSupply.mockClear();
    h.openSavingsWithdraw.mockClear();
    h.openStUsdsSupply.mockClear();
    h.openStUsdsWithdraw.mockClear();
    h.openVaultSupply.mockClear();
    h.openVaultWithdraw.mockClear();
    h.openPendleSupply.mockClear();
    h.openPendleWithdraw.mockClear();
    h.openRewardsSupply.mockClear();
    h.openRewardsWithdraw.mockClear();
    h.switchChainAsync.mockReset();
    h.switchChainAsync.mockResolvedValue(undefined);
    h.setIsAutoSwitching.mockClear();
    h.setAutoSwitchIntent.mockClear();
    h.chainId = 1;
    h.chains = [{ id: 1 }, { id: 8453 }, { id: 10 }];
    h.geoDisabledModules.clear();
    h.canSwitchChain = true;
    h.pendleMarket.expiry = 4102444800;
  });
  afterEach(() => cleanup());

  it('resolves a savings position on the connected chain to an opener that launches the supply modal', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(position('savings'));

    expect(handler).toBeTypeOf('function');
    handler!();
    expect(h.openSavingsSupply).toHaveBeenCalledTimes(1);
  });

  it('re-reads the positions and balances once a transaction from any product succeeds', () => {
    vi.useFakeTimers();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    renderHook(() => usePortfolioPositionActions(), { wrapper });

    const options = Object.values(h.modalOptions);
    expect(options).toHaveLength(5);
    for (const { onSuccess } of options) {
      invalidate.mockClear();
      onSuccess!();
      const keys = [['readContract'], ['readContracts'], ['balance'], ['token-balances']];
      expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(keys);
      // Once more, for an RPC node that was a block behind.
      vi.advanceTimersByTime(5_000);
      expect(invalidate).toHaveBeenCalledTimes(keys.length * 2);
    }
    invalidate.mockRestore();
    vi.useRealTimers();
  });

  it('switches to the position chain first, then opens, for a savings position off the connected chain', async () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });

    // Card scoped to Base while the wallet sits on mainnet: supply belongs to
    // the position's chain, so the handler moves the wallet there first.
    const handler = result.current.resolveSupply(position('savings', { chainId: 8453 }));

    expect(handler).toBeTypeOf('function');
    await handler!();

    expect(h.switchChainAsync).toHaveBeenCalledWith({ chainId: 8453 });
    expect(h.openSavingsSupply).toHaveBeenCalledTimes(1);
    expect(h.switchChainAsync.mock.invocationCallOrder[0]).toBeLessThan(
      h.openSavingsSupply.mock.invocationCallOrder[0]
    );
  });

  it("switches to the card's own chain, never the Tenderly fork, for a mainnet card in a dev build (APP-563 #1)", async () => {
    h.chainId = 8453; // wallet on Base
    h.chains = [{ id: 1 }, { id: 314310 }, { id: 8453 }]; // dev config: Ethereum + fork + L2s
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });

    // The card's balance was read from real mainnet; opening on the fork
    // would show fork state that does not match the card.
    await result.current.resolveSupply(position('savings', { chainId: 1 }))!();

    expect(h.switchChainAsync).toHaveBeenCalledWith({ chainId: 1 });
    expect(h.switchChainAsync).not.toHaveBeenCalledWith({ chainId: 314310 });
    expect(h.openSavingsSupply).toHaveBeenCalledTimes(1);
  });

  it('switches to the fork for a fork card (a fork session collapses the family to the fork)', async () => {
    h.chainId = 8453;
    h.chains = [{ id: 1 }, { id: 314310 }, { id: 8453 }];
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });

    await result.current.resolveSupply(position('stusds', { chainId: 314310 }))!();

    expect(h.switchChainAsync).toHaveBeenCalledWith({ chainId: 314310 });
    expect(h.openStUsdsSupply).toHaveBeenCalledTimes(1);
  });

  it('resolves a Morpho vault position to an opener that launches the vault modal with its config', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(
      position('vault', { id: 'vault-morpho-0xabc', address: '0xABC', rate: 0.0445 })
    );

    expect(handler).toBeTypeOf('function');
    handler!();
    expect(h.openVaultSupply).toHaveBeenCalledWith({
      vaultAddress: '0xABC',
      assetToken: { symbol: 'USDC' },
      vaultName: 'USDC Risk Capital',
      netRate: 0.0445
    });
  });

  it('resolves a Morpho vault from its own chain while the wallet is on an L2, switching first', async () => {
    h.chainId = 8453; // wallet on Base; the vault lives on mainnet
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(
      position('vault', { id: 'vault-morpho-0xabc', address: '0xABC', rate: 0.0445 })
    );

    expect(handler).toBeTypeOf('function');
    await handler!();

    expect(h.switchChainAsync).toHaveBeenCalledWith({ chainId: 1 });
    expect(h.openVaultSupply).toHaveBeenCalledWith({
      vaultAddress: '0xABC', // resolved on the position's chain, not the wallet's
      assetToken: { symbol: 'USDC' },
      vaultName: 'USDC Risk Capital',
      netRate: 0.0445
    });
  });

  it('returns undefined for a vault position outside the Morpho registry (no in-place modal)', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    expect(result.current.resolveSupply(position('vault', { id: 'vault-other-0xdef' }))).toBeUndefined();
  });

  it('resolves a rewards position to an opener that launches the rewards modal with its config', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(
      position('rewards', { id: 'rewards-spk', address: '0xFA12', rate: 0.045 })
    );

    expect(handler).toBeTypeOf('function');
    handler!();
    expect(h.openRewardsSupply).toHaveBeenCalledWith({
      contractAddress: '0xFA12',
      supplyToken: { symbol: 'USDS' },
      displayName: 'SPK Rewards',
      productName: 'With: USDS Get: SPK',
      rewardTokenSymbol: 'SPK',
      rate: 0.045
    });
  });

  it('omits the rewards-in token for a points farm (Chronicle) and titles it as Chronicle Points Rewards', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(
      position('rewards', { id: 'rewards-cle', address: '0xC1E0', rate: undefined })
    );

    handler!();
    expect(h.openRewardsSupply).toHaveBeenCalledWith({
      contractAddress: '0xC1E0',
      supplyToken: { symbol: 'USDS' },
      displayName: 'Chronicle Points Rewards',
      productName: 'Chronicle Points',
      rewardTokenSymbol: undefined,
      rate: undefined
    });
  });

  it('resolves a rewards position from its own chain registry while the wallet is on an L2', async () => {
    h.chainId = 8453; // wallet on Base; the farm lives on mainnet
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(
      position('rewards', { id: 'rewards-spk', address: '0xFA12', rate: 0.045 })
    );

    expect(handler).toBeTypeOf('function');
    await handler!();

    expect(h.switchChainAsync).toHaveBeenCalledWith({ chainId: 1 });
    expect(h.openRewardsSupply).toHaveBeenCalledWith({
      contractAddress: '0xFA12',
      supplyToken: { symbol: 'USDS' },
      displayName: 'SPK Rewards',
      productName: 'With: USDS Get: SPK',
      rewardTokenSymbol: 'SPK',
      rate: 0.045
    });
  });

  it('returns undefined for a rewards position with no known contract (caller navigates)', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });

    expect(
      result.current.resolveSupply(position('rewards', { id: 'rewards-spk', address: '0xBEEF' }))
    ).toBeUndefined();
    expect(result.current.resolveSupply(position('rewards', { id: 'rewards-spk' }))).toBeUndefined();
    expect(h.openRewardsSupply).not.toHaveBeenCalled();
  });

  it('resolves a stUSDS position on the connected chain to an opener that launches the stUSDS modal', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(position('stusds'));

    expect(handler).toBeTypeOf('function');
    handler!();
    expect(h.openStUsdsSupply).toHaveBeenCalledTimes(1);
  });

  it('switches to mainnet first, then opens, for a stUSDS position while the wallet is on an L2', async () => {
    h.chainId = 8453; // wallet on Base; stUSDS position lives on mainnet
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(position('stusds'));

    expect(handler).toBeTypeOf('function');
    await handler!();

    expect(h.switchChainAsync).toHaveBeenCalledWith({ chainId: 1 });
    expect(h.openStUsdsSupply).toHaveBeenCalledTimes(1);
  });

  it('records the causing module for the network toast before switching', async () => {
    h.chainId = 8453;
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(position('fixed', { id: 'fixed-0x9c5', address: '0x9C5' }));

    await handler!();

    // Flags first, switch second — the toast fires on the chain change and
    // must find the reason already recorded. Left set on success: the toast
    // consumes and clears them.
    expect(h.setAutoSwitchIntent).toHaveBeenCalledExactlyOnceWith(Intent.FIXED_INTENT);
    expect(h.setIsAutoSwitching).toHaveBeenCalledExactlyOnceWith(true);
    expect(h.setAutoSwitchIntent.mock.invocationCallOrder[0]).toBeLessThan(
      h.switchChainAsync.mock.invocationCallOrder[0]
    );
  });

  it('returns undefined for a cross-chain position when the wallet is a Safe (caller navigates)', () => {
    // A Safe can't switch networks from the dapp: resolving to the switching
    // handler would leave a button that silently no-ops forever (APP-486).
    h.chainId = 8453;
    h.canSwitchChain = false;
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });

    expect(result.current.resolveSupply(position('savings', { chainId: 1 }))).toBeUndefined();
    expect(h.switchChainAsync).not.toHaveBeenCalled();
    expect(h.openSavingsSupply).not.toHaveBeenCalled();
  });

  it('still resolves an in-place opener for a Safe when the position is on the connected chain', () => {
    h.canSwitchChain = false;
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(position('savings'));

    expect(handler).toBeTypeOf('function');
    handler!();
    expect(h.openSavingsSupply).toHaveBeenCalledTimes(1);
    expect(h.switchChainAsync).not.toHaveBeenCalled();
  });

  it('opens nothing and clears the auto flags when the wallet declines the switch', async () => {
    h.chainId = 8453;
    h.switchChainAsync.mockRejectedValue(new Error('user rejected'));
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(position('fixed', { id: 'fixed-0x9c5', address: '0x9C5' }));

    await handler!();

    expect(h.openPendleSupply).not.toHaveBeenCalled();
    expect(h.setIsAutoSwitching).toHaveBeenLastCalledWith(false);
    expect(h.setAutoSwitchIntent).toHaveBeenLastCalledWith(null);
  });

  it('engages no switch machinery when the position is on the connected chain', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    result.current.resolveSupply(position('savings'))!();

    expect(h.openSavingsSupply).toHaveBeenCalledTimes(1);
    expect(h.switchChainAsync).not.toHaveBeenCalled();
    expect(h.setIsAutoSwitching).not.toHaveBeenCalled();
    expect(h.setAutoSwitchIntent).not.toHaveBeenCalled();
  });

  it('resolves a fixed (Pendle) position to an opener that launches the supply modal with its market', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(position('fixed', { id: 'fixed-0x9c5', address: '0x9C5' }));

    expect(handler).toBeTypeOf('function');
    handler!();
    expect(h.openPendleSupply).toHaveBeenCalledWith(h.pendleMarket);
  });

  it('switches to mainnet first, then opens the market modal, for a fixed position while on an L2', async () => {
    h.chainId = 8453; // wallet on Base; the PT position lives on mainnet
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    const handler = result.current.resolveSupply(position('fixed', { id: 'fixed-0x9c5', address: '0x9C5' }));

    expect(handler).toBeTypeOf('function');
    await handler!();

    expect(h.switchChainAsync).toHaveBeenCalledWith({ chainId: 1 });
    expect(h.openPendleSupply).toHaveBeenCalledWith(h.pendleMarket);
    expect(h.switchChainAsync.mock.invocationCallOrder[0]).toBeLessThan(
      h.openPendleSupply.mock.invocationCallOrder[0]
    );
  });

  it('returns undefined for a matured fixed market (redemption lives on the overview)', () => {
    h.pendleMarket.expiry = 1; // long past
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    expect(
      result.current.resolveSupply(position('fixed', { id: 'fixed-0x9c5', address: '0x9C5' }))
    ).toBeUndefined();
    expect(h.openPendleSupply).not.toHaveBeenCalled();
  });

  it('returns undefined for a fixed position whose address is not in the market registry', () => {
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    expect(
      result.current.resolveSupply(position('fixed', { id: 'fixed-0x404', address: '0x404' }))
    ).toBeUndefined();
    expect(h.openPendleSupply).not.toHaveBeenCalled();
  });

  it('returns undefined for a savings position when the savings module is geo-restricted (caller navigates to the product page)', () => {
    h.geoDisabledModules.add('savings');
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });

    expect(result.current.resolveSupply(position('savings'))).toBeUndefined();
    expect(h.openSavingsSupply).not.toHaveBeenCalled();
  });

  it('gates every in-place modal family by its own geo module', () => {
    // kind → its geo ModuleId (stusds rides the expert module).
    const families = [
      ['rewards', 'rewards', { id: 'rewards-spk', address: '0xFA12' }],
      ['vault', 'vaults', { id: 'vault-morpho-0xabc', address: '0xABC' }],
      ['stusds', 'expert', {}],
      ['fixed', 'fixed', { id: 'fixed-0x9c5', address: '0x9C5' }]
    ] as const;

    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });
    for (const [kind, moduleId, over] of families) {
      expect(result.current.resolveSupply(position(kind, over))).toBeTypeOf('function');
      h.geoDisabledModules.add(moduleId);
      expect(result.current.resolveSupply(position(kind, over))).toBeUndefined();
    }
  });

  it('leaves other modules resolvable while one is geo-restricted', () => {
    h.geoDisabledModules.add('savings');
    const { result } = renderHook(() => usePortfolioPositionActions(), { wrapper });

    result.current.resolveSupply(position('stusds'))!();
    expect(h.openStUsdsSupply).toHaveBeenCalledTimes(1);
  });

  describe('withdraw', () => {
    const FAMILIES = [
      ['savings', {}, () => h.openSavingsWithdraw],
      ['rewards', { id: 'rewards-spk', address: '0xFA12' }, () => h.openRewardsWithdraw],
      ['vault', { id: 'vault-morpho-0xabc', address: '0xABC' }, () => h.openVaultWithdraw],
      ['stusds', {}, () => h.openStUsdsWithdraw],
      ['fixed', { id: 'fixed-0x9c5', address: '0x9C5' }, () => h.openPendleWithdraw]
    ] as const;

    beforeEach(() => {
      for (const id of ['savings', 'rewards', 'vaults', 'expert', 'fixed']) h.geoDisabledModules.add(id);
    });

    const withdrawAction = (kind: (typeof FAMILIES)[number][0], over: Partial<SuppliedPosition>) =>
      renderHook(() => usePortfolioPositionActions(), {
        wrapper
      }).result.current.resolveWithdraw(position(kind, over));

    const withdrawHandler = (...args: Parameters<typeof withdrawAction>) => {
      const action = withdrawAction(...args);
      if (typeof action !== 'function') throw new Error(`no handler: ${action}`);
      return action;
    };

    it.each(FAMILIES)('opens the %s withdraw modal in place in a restricted region', (kind, over, opener) => {
      withdrawHandler(kind, over)();

      expect(opener()).toHaveBeenCalledTimes(1);
      expect(h.switchChainAsync).not.toHaveBeenCalled();
    });

    it.each(FAMILIES)(
      'switches network first for a %s position on another chain',
      async (kind, over, opener) => {
        h.chainId = 8453;
        await withdrawHandler(kind, over)();

        expect(h.switchChainAsync).toHaveBeenCalledExactlyOnceWith({ chainId: 1 });
        expect(opener()).toHaveBeenCalledTimes(1);
        expect(h.switchChainAsync.mock.invocationCallOrder[0]).toBeLessThan(
          opener().mock.invocationCallOrder[0]
        );
      }
    );

    it('switches to the L2 a Savings position lives on', async () => {
      await withdrawHandler('savings', { chainId: 10 })();

      expect(h.switchChainAsync).toHaveBeenCalledExactlyOnceWith({ chainId: 10 });
      expect(h.openSavingsWithdraw).toHaveBeenCalledTimes(1);
    });

    it('opens nothing when the wallet declines the switch', async () => {
      h.switchChainAsync.mockRejectedValue(new Error('user rejected'));
      await withdrawHandler('savings', { chainId: 10 })();

      expect(h.openSavingsWithdraw).not.toHaveBeenCalled();
      expect(h.setIsAutoSwitching).toHaveBeenLastCalledWith(false);
    });

    it('reports a Safe on another chain as blocked, not as a product without a modal', () => {
      h.canSwitchChain = false;
      expect(withdrawAction('savings', { chainId: 10 })).toBe(SWITCH_BLOCKED);
      expect(withdrawAction('vault', { chainId: 10, address: '0xDEF' })).toBeUndefined();
    });

    it('opens in place for a Safe on the position chain', () => {
      h.canSwitchChain = false;
      withdrawHandler('savings', {})();
      expect(h.openSavingsWithdraw).toHaveBeenCalledTimes(1);
    });
  });
});
