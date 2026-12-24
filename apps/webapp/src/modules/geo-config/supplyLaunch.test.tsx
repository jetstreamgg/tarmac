import { i18n } from '@lingui/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendleMarketConfig, Token } from '@/hooks';
import type { GeoConfigContextValue, ModuleId } from './types';

// Every Earn product's supply launcher against the region, including a Supply
// click that resumes after connecting. The geo context value is the only thing
// the cases vary.

i18n.load('en', {});
i18n.activate('en');

const h = vi.hoisted(() => ({ launch: vi.fn(), connected: true }));

vi.mock('posthog-js/react', async () => {
  const posthog = (await import('posthog-js')).default;
  return { usePostHog: () => posthog };
});
vi.mock('wagmi', async importOriginal => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ address: undefined, isConnected: h.connected, isConnecting: false }),
  useChains: () => [{ id: 1, name: 'Ethereum' }]
}));
vi.mock('@/modules/ui/context/ConnectedContext', () => ({
  useConnectedContext: () => ({ isConnectedAndAcceptedTerms: h.connected })
}));
vi.mock('@/modules/ui/components/ConnectModal', () => ({ ConnectModal: () => null }));
vi.mock('@/modules/ui/context/TransactionContext', () => ({ useTransaction: () => ({ launch: h.launch }) }));
// The launchers only hand these to launch() as an element; they never render here.
vi.mock('@/modules/savings/components/SavingsModalForm', () => ({ SavingsModalForm: () => null }));
vi.mock('@/modules/stusds/components/StUsdsModalForm', () => ({ StUsdsModalForm: () => null }));
vi.mock('@/modules/morpho/components/VaultModalForm', () => ({ VaultModalForm: () => null }));
vi.mock('@/modules/rewards/components/RewardsModalForm', () => ({ RewardsModalForm: () => null }));
vi.mock('@/modules/pendle/components/PendleModalForm', () => ({ PendleModalForm: () => null }));

import { AnalyticsFlowProvider } from '@/modules/analytics/context/AnalyticsFlowContext';
import { useVaultModal } from '@/modules/morpho/hooks/useVaultModal';
import { usePendleModal } from '@/modules/pendle/hooks/usePendleModal';
import { useRewardsModal } from '@/modules/rewards/hooks/useRewardsModal';
import { useSavingsModal } from '@/modules/savings/hooks/useSavingsModal';
import { useStUsdsModal } from '@/modules/stusds/hooks/useStUsdsModal';
import { ConnectModalProvider } from '@/modules/ui/context/ConnectModalContext';
import {
  CONTINUATION_DELAY_MS,
  ConnectThenActProvider,
  useConnectThenAct
} from '@/modules/ui/context/ConnectThenActContext';
import { GeoConfigContext } from './context/GeoConfigContext';

type Launcher = { supply: () => void; withdraw: () => void };

const USDS = { symbol: 'USDS' } as Token;
const VAULT = { vaultAddress: '0x1', assetToken: USDS, vaultName: 'Vault' } as const;
const FARM = { contractAddress: '0x2', supplyToken: USDS, displayName: 'Farm', productName: 'Farm' } as const;
const MARKET = { underlyingSymbol: 'sUSDS' } as PendleMarketConfig;

const PRODUCTS: { moduleId: ModuleId; useLauncher: () => Launcher }[] = [
  {
    moduleId: 'savings',
    useLauncher: () => {
      const { openSupply, openWithdraw } = useSavingsModal();
      return { supply: () => openSupply(), withdraw: () => openWithdraw() };
    }
  },
  {
    moduleId: 'expert',
    useLauncher: () => {
      const { openSupply, openWithdraw } = useStUsdsModal();
      return { supply: () => openSupply(), withdraw: () => openWithdraw() };
    }
  },
  {
    moduleId: 'vaults',
    useLauncher: () => {
      const { openSupply, openWithdraw } = useVaultModal();
      return { supply: () => openSupply(VAULT), withdraw: () => openWithdraw(VAULT) };
    }
  },
  {
    moduleId: 'rewards',
    useLauncher: () => {
      const { openSupply, openWithdraw } = useRewardsModal();
      return { supply: () => openSupply(FARM), withdraw: () => openWithdraw(FARM) };
    }
  },
  {
    moduleId: 'fixed',
    useLauncher: () => {
      const { openSupply, openWithdraw } = usePendleModal();
      return { supply: () => openSupply(MARKET), withdraw: () => openWithdraw(MARKET) };
    }
  }
];

type Region = 'loading' | 'open' | 'restricted';

/** `restricted` turns off only the product under test, so a wrong module id fails. */
const geo = (region: Region, moduleId: ModuleId): GeoConfigContextValue => ({
  config: undefined,
  isLoading: region === 'loading',
  error: null,
  isModuleEnabled: id => region === 'open' || (region === 'restricted' && id !== moduleId),
  getModuleRestrictionReason: () => undefined,
  isRegionRestricted: region !== 'open',
  isRegionVerified: region !== 'loading',
  isCookieBannerRequired: false
});

const launchedFlows = () => h.launch.mock.calls.map(([config]) => config.backgroundContent.props.flow);

describe.each(PRODUCTS)('$moduleId supply launch', ({ moduleId, useLauncher }) => {
  const Card = () => {
    const { supply, withdraw } = useLauncher();
    const supplyOrConnect = useConnectThenAct(supply);
    return (
      <>
        <button onClick={supplyOrConnect}>Supply</button>
        <button onClick={withdraw}>Withdraw</button>
      </>
    );
  };
  const ui = (region: Region) => (
    <GeoConfigContext.Provider value={geo(region, moduleId)}>
      <AnalyticsFlowProvider>
        <ConnectModalProvider>
          <ConnectThenActProvider>
            <Card />
          </ConnectThenActProvider>
        </ConnectModalProvider>
      </AnalyticsFlowProvider>
    </GeoConfigContext.Provider>
  );
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  beforeEach(() => {
    vi.useFakeTimers();
    h.launch.mockClear();
    h.connected = true;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('opens supply and withdraw in an unrestricted region', () => {
    render(ui('open'));
    click('Supply');
    click('Withdraw');

    expect(launchedFlows()).toEqual(['supply', 'withdraw']);
  });

  it.each<Region>(['restricted', 'loading'])('opens only withdraw while the region is %s', region => {
    render(ui(region));
    click('Supply');
    expect(h.launch).not.toHaveBeenCalled();

    click('Withdraw');
    expect(launchedFlows()).toEqual(['withdraw']);
  });

  // The click's callback is held until the wallet connects, so each case sets a
  // region at the click and another by the time the supply resumes.
  it.each<[Region, Region, string[]]>([
    ['restricted', 'restricted', []],
    ['loading', 'restricted', []],
    ['open', 'restricted', []],
    ['loading', 'open', ['supply']]
  ])('region %s at the click, %s after connecting: launches %j', (atClick, onResume, flows) => {
    h.connected = false;
    const view = render(ui(atClick));
    click('Supply');
    expect(h.launch).not.toHaveBeenCalled();

    h.connected = true;
    view.rerender(ui(onResume));
    act(() => vi.advanceTimersByTime(CONTINUATION_DELAY_MS));

    expect(launchedFlows()).toEqual(flows);
  });
});
