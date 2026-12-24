import { Intent } from '@/lib/enums';
import { act, render } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chainId as chainIdMap } from '@/utils/chainId';
import { FALLBACK_CONFIG } from '@/modules/geo-config/constants';
import { GeoConfigContext } from '@/modules/geo-config/context/GeoConfigContext';
import { recordLimitedAccessDismissal } from '@/modules/geo-config/limitedAccessStorage';
import type { GeoConfigContextValue } from '@/modules/geo-config/types';

// Chain resolution on a module route: which wallet switches the app asks for,
// and which redirects it makes. Every bug this file pins came in from the same
// direction — a wallet parked on a chain the app doesn't configure, which wagmi
// refuses to move `config.state.chainId` onto, so the app keeps reading against
// the last configured chain while the wallet is somewhere else. That state used
// to sit behind a blocking dialog; it is reachable now.
//
// The rule the tests below encode: a wallet chain change NEVER asks for the
// chain back, because changing network is a deliberate act. Navigating to a
// module that needs a chain does.

const TENDERLY: number = chainIdMap.tenderly;
const BASE = 8453; // configured — wagmi will move the store chain onto it
const POLYGON = 137; // configured by nothing here — the off-config case

const CHAINS = [
  { id: TENDERLY, name: 'Tenderly Mainnet' },
  { id: BASE, name: 'Tenderly Base' }
];

// Mutable per-test state the mocked hooks read through. vi.mock is hoisted, so
// module-level lets are the way to vary a mocked hook between renders.
let mockPathname = '/earn';
// The route the outlet is showing. Undefined = in step with the pathname (the
// settled state); set it to stage a transition mid-flight.
let mockCommittedPathname: string | undefined;
let mockConfigChainId = TENDERLY;
let mockWalletChainId: number | undefined = TENDERLY;
let mockRewardContracts: { contractAddress: string }[] | undefined = [];
let mockConnectionStatus = 'connected';
let mockIsModalOpen = false;
let mockIsSafeWallet = false;

const mockNavigate = vi.fn();
const mockSwitchChain = vi.fn();
let switchMutation: { onSuccess?: () => void; onError?: () => void } = {};
let mockIsSwitchPending = false;

// A stand-in for the connector's event emitter, which is how a wallet-side
// chain change reaches the app.
type Handler = (data: { chainId?: number }) => void;
const listeners = new Set<Handler>();
const emitter = {
  on: (_e: string, fn: Handler) => listeners.add(fn),
  off: (_e: string, fn: Handler) => listeners.delete(fn)
};
function walletEmitsChainChange(chainId: number) {
  mockWalletChainId = chainId;
  if (CHAINS.some(c => c.id === chainId)) mockConfigChainId = chainId;
  listeners.forEach(fn => fn({ chainId }));
}

// A real URLSearchParams. `network=` is no longer app state, but an incoming
// one is still honoured once and then stripped, so the tests need a store that
// can actually be read and written. This is the COMMITTED match's search (what
// `useAppSearchParams` hands out); the location's search is derived from it
// unless a test stages the two apart.
let search = new URLSearchParams();
// The location's parsed search. Undefined = in step with `search` (settled).
let mockLocationSearch: Record<string, string> | undefined;
const setSearchParams = vi.fn((updater: (p: URLSearchParams) => URLSearchParams) => {
  search = new URLSearchParams(updater(new URLSearchParams(search)));
});

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({
      location: { pathname: mockPathname, search: mockLocationSearch ?? Object.fromEntries(search) }
    })
}));
vi.mock('@/lib/navigation', async () => {
  const { pathToIntent } = await import('@/lib/routes');
  const { Intent } = await import('@/lib/enums');
  return {
    keepSearch: (prev: Record<string, string>) => prev,
    useAppSearchParams: () => [search, setSearchParams],
    useRouteEntityParams: () => ({ rewardContract: undefined }),
    useRouteIntent: () => pathToIntent(mockCommittedPathname ?? mockPathname) ?? Intent.BALANCES_INTENT
  };
});
vi.mock('wagmi', () => ({
  useChainId: () => mockConfigChainId,
  useChains: () => CHAINS,
  useConnection: () => ({
    connector: { id: 'walletConnect', emitter },
    chainId: mockWalletChainId,
    status: mockConnectionStatus
  }),
  // The settle callbacks ride on each call, and only the latest request's
  // fire — the same as TanStack's per-call mutate callbacks.
  // A request stays pending until a test settles it through those callbacks.
  useSwitchChain: () => ({
    isPending: mockIsSwitchPending,
    switchChain: (vars: { chainId: number }, callbacks?: typeof switchMutation) => {
      mockIsSwitchPending = true;
      switchMutation = {
        onSuccess: () => {
          mockIsSwitchPending = false;
          callbacks?.onSuccess?.();
        },
        onError: () => {
          mockIsSwitchPending = false;
          callbacks?.onError?.();
        }
      };
      mockSwitchChain(vars);
    }
  })
}));
vi.mock('@/hooks', () => ({
  useAvailableTokenRewardContracts: () => mockRewardContracts,
  useIsSafeWallet: () => mockIsSafeWallet,
  // The real one reads the same two wagmi hooks mocked above; inlining its rule
  // here keeps the mock honest without pulling the whole barrel in.
  useAppChainId: () =>
    mockWalletChainId !== undefined && !CHAINS.some(c => c.id === mockWalletChainId)
      ? mockWalletChainId
      : mockConfigChainId
}));

// Everything below is orchestration the chain rules don't touch.
const mockValidateSearchParams = vi.fn<(p: URLSearchParams, intent: unknown) => URLSearchParams>(p => p);
vi.mock('@/modules/utils/validateSearchParams', () => ({
  validateSearchParams: (p: URLSearchParams, intent: unknown) => mockValidateSearchParams(p, intent)
}));
vi.mock('@/modules/ui/context/ConnectedContext', () => ({
  useConnectedContext: () => ({ isAuthorized: true })
}));
vi.mock('@/modules/ui/context/TransactionContext', () => ({
  useTransaction: () => ({ closeOnNavigation: vi.fn(), isModalOpen: mockIsModalOpen })
}));
// The pending switch lives on NetworkSwitchContext, which the hook both writes
// and reads back (through `useTargetChainId`). A small external store stands in
// for the provider's state so a write re-renders the hook as the real one does.
type PendingSwitch = { from: number; to: number } | undefined;
let pendingSwitchState: PendingSwitch;
const pendingSwitchListeners = new Set<() => void>();
const pendingSwitchStore = {
  subscribe: (fn: () => void) => {
    pendingSwitchListeners.add(fn);
    return () => pendingSwitchListeners.delete(fn);
  },
  get: () => pendingSwitchState,
  set: (next: PendingSwitch) => {
    pendingSwitchState = next;
    pendingSwitchListeners.forEach(fn => fn());
  }
};
const mockSetIsSwitchingNetwork = vi.fn();
const mockSetIsAutoSwitching = vi.fn();
function useMockPendingSwitch() {
  const pending = useSyncExternalStore(pendingSwitchStore.subscribe, pendingSwitchStore.get);
  // The provider's own rule: any wallet move off `from` (or a disconnect) ends
  // the wait. It adjusts during render; reading through the guard is enough here.
  return pending !== undefined && mockWalletChainId !== pending.from ? undefined : pending;
}
vi.mock('@/modules/ui/context/NetworkSwitchContext', async () => {
  const { getRouteChainAction } = await import('@/lib/widget-network-map');
  const canWaitOnPendingSwitch = (intent: Intent, pending: { to: number }, chains: { id: number }[]) =>
    getRouteChainAction(intent, pending.to, { chains }).kind === 'render';
  return {
    canWaitOnPendingSwitch,
    useNetworkSwitch: () => ({
      setIsSwitchingNetwork: mockSetIsSwitchingNetwork,
      setIsAutoSwitching: mockSetIsAutoSwitching,
      pendingSwitch: useMockPendingSwitch(),
      setPendingSwitch: pendingSwitchStore.set
    }),
    useTargetChainId: (intent: Intent) => {
      const pending = useMockPendingSwitch();
      // The real one reads `useAppChainId`, whose rule is inlined in the
      // '@/hooks' mock above.
      const appChainId =
        mockWalletChainId !== undefined && !CHAINS.some(c => c.id === mockWalletChainId)
          ? mockWalletChainId
          : mockConfigChainId;
      return pending !== undefined && canWaitOnPendingSwitch(intent, pending, CHAINS)
        ? pending.to
        : appChainId;
    }
  };
});
vi.mock('@/modules/analytics/hooks/useAppAnalytics', () => ({
  useAppAnalytics: () => ({ trackNetworkAutoSwitched: vi.fn() })
}));
vi.mock('@/modules/analytics/lib/trackRouteRedirected', () => ({ trackRouteRedirected: vi.fn() }));
// The governance and Safe toasts are the real hooks; only raising one is mocked.
const mockToast = vi.fn<(content: unknown, options: { id: string }) => void>();
vi.mock('@/components/ui/use-toast', () => ({
  toast: { dismiss: vi.fn() },
  toastWithClose: (content: unknown, options: { id: string }) => mockToast(content, options)
}));
vi.mock('@/modules/upgrade/hooks/useUpgradeModal', () => ({ useUpgradeModal: () => ({ open: vi.fn() }) }));
const mockGovernanceToast = vi.fn();
vi.mock('./useGovernanceMigrationToast', async io => {
  const actual = await io<typeof import('./useGovernanceMigrationToast')>();
  return {
    useGovernanceMigrationToast: (enabled: boolean) => {
      mockGovernanceToast(enabled);
      actual.useGovernanceMigrationToast(enabled);
    }
  };
});
vi.mock('./useSpkStakingRewardsToast', () => ({ useSpkStakingRewardsToast: () => {} }));
vi.mock('./useUsdsSkyRewardsToast', () => ({ useUsdsSkyRewardsToast: () => {} }));
vi.mock('./useSealEnginePositionToast', () => ({ useSealEnginePositionToast: () => {} }));
vi.mock('./useNotificationQueue', () => ({
  useNotificationQueue: () => ({ shouldShowNotification: (id: string) => id === 'governance-migration' })
}));
vi.mock('./usePageLoadNotifications', () => ({ usePageLoadNotifications: () => [] }));
vi.mock('@/modules/upgrade/hooks/useUpgradeDeepLink', () => ({ useUpgradeDeepLink: () => {} }));

const { useAppOrchestration } = await import('./useAppOrchestration');

let mockGeo: GeoConfigContextValue | undefined;

function Probe() {
  useAppOrchestration();
  return null;
}

/** Mounts the hook and returns a `refresh` that re-renders it in place. */
function mount() {
  // A fresh element each time: React bails out of a re-render given the same
  // reference, and these tests change module-level state between renders.
  const tree = () =>
    mockGeo ? (
      <GeoConfigContext.Provider value={mockGeo}>
        <Probe />
      </GeoConfigContext.Provider>
    ) : (
      <Probe />
    );
  const result = render(tree());
  return { refresh: () => result.rerender(tree()) };
}

const redirectedHome = () =>
  mockNavigate.mock.calls.some(([arg]) => (arg as { to: string }).to === '/portfolio');

beforeEach(() => {
  mockPathname = '/earn';
  mockCommittedPathname = undefined;
  mockLocationSearch = undefined;
  mockIsModalOpen = false;
  mockIsSafeWallet = false;
  mockGeo = undefined;
  mockConfigChainId = TENDERLY;
  mockWalletChainId = TENDERLY;
  mockRewardContracts = [];
  mockConnectionStatus = 'connected';
  search = new URLSearchParams();
  listeners.clear();
  switchMutation = {};
  mockIsSwitchPending = false;
  pendingSwitchState = undefined;
  pendingSwitchListeners.clear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useAppOrchestration — chain resolution', () => {
  it('asks for nothing when the wallet moves to an unconfigured chain on /earn', () => {
    const { refresh } = mount();
    mockSwitchChain.mockClear();
    mockNavigate.mockClear();

    walletEmitsChainChange(POLYGON);
    refresh();

    // Changing network is deliberate. The app neither argues with it...
    expect(mockSwitchChain).not.toHaveBeenCalled();
    // ...nor throws the user off a surface that runs on any chain.
    expect(redirectedHome()).toBe(false);
  });

  it('asks for a supported chain when the user then navigates to a mainnet-only module', () => {
    const { refresh } = mount();
    walletEmitsChainChange(POLYGON);
    refresh();
    mockSwitchChain.mockClear();
    mockNavigate.mockClear();

    // The user asks for a product — that is what earns the prompt.
    mockPathname = '/earn/rewards/0xabc';
    refresh();

    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: TENDERLY });
    expect(redirectedHome()).toBe(false);
  });

  it('holds the module route while that switch is in flight', () => {
    const { refresh } = mount();
    walletEmitsChainChange(POLYGON);
    refresh();
    mockPathname = '/earn/rewards/0xabc';
    refresh();
    expect(mockSwitchChain).toHaveBeenCalledTimes(1);
    mockNavigate.mockClear();

    // An unrelated query settles while the wallet is still deciding. Without a
    // pending target to validate against, this re-render sees the chain being
    // LEFT, finds the visit's switch chance spent, and bounces home a beat
    // before the wallet answers — the "page flashes, then Portfolio" report.
    mockRewardContracts = [{ contractAddress: '0xabc' }];
    refresh();

    expect(redirectedHome()).toBe(false);
  });

  it('holds the redirect while a transaction modal is open, so its chain guard can show, and redirects once it closes', () => {
    mockPathname = '/stake';
    const { refresh } = mount();
    mockNavigate.mockClear();

    mockIsModalOpen = true;
    walletEmitsChainChange(POLYGON);
    refresh();
    // The modal's own guard offers "Switch to X"; navigating now would close it.
    expect(redirectedHome()).toBe(false);

    mockIsModalOpen = false;
    refresh();
    expect(redirectedHome()).toBe(true);
  });

  it('redirects home, without asking for a chain, when the wallet leaves a module mid-visit', () => {
    mockPathname = '/stake';
    const { refresh } = mount();
    mockSwitchChain.mockClear();
    mockNavigate.mockClear();

    walletEmitsChainChange(POLYGON);
    refresh();

    // Stake cannot run there, so the route gives way...
    expect(redirectedHome()).toBe(true);
    // ...and that is the whole response. Asking for the chain back would be the
    // prompt the redirect just declined to make, and the Portfolio it lands on
    // has no use for it. (The intent changes on arrival, which resets the
    // visit's switch chance — so nothing else would stop it.)
    mockPathname = '/portfolio';
    refresh();
    expect(mockSwitchChain).not.toHaveBeenCalled();
  });

  // The wallet's answer to "please switch to X" is not always X. A user shown
  // the prompt can open their wallet and pick something else entirely, and that
  // ends the wait just as much as honouring it. Matching only the requested
  // chain leaves the app pointed at a chain the wallet is not on for the rest
  // of the session — every later navigation, and the reward contracts the
  // routes resolve, all read the frozen value.
  it('stops waiting when the wallet lands somewhere other than the chain asked for', () => {
    mockPathname = '/stake';
    mockWalletChainId = POLYGON;
    const { refresh } = mount();
    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: TENDERLY });
    mockNavigate.mockClear();

    // The user picks Base instead. Stake does not run there.
    walletEmitsChainChange(BASE);
    refresh();

    expect(redirectedHome()).toBe(true);
  });

  it('does not re-ask after the user declines the switch, and gives way instead', () => {
    // Landing on a mainnet-only module with the wallet already off-config: the
    // arrival is the ask, so this one does prompt.
    mockPathname = '/stake';
    mockWalletChainId = POLYGON;
    const { refresh } = mount();
    expect(mockSwitchChain).toHaveBeenCalledTimes(1);
    mockNavigate.mockClear();

    switchMutation.onError?.(); // the user declines
    mockSwitchChain.mockClear();
    refresh();

    // One prompt per visit: the wallet is where the user wants it, and the
    // route gives way rather than asking twice.
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(redirectedHome()).toBe(true);
  });
});

// A switch the wallet has not answered: a prompt still open while the user
// clicks around, or a wallet stuck "connecting" to the chain it is on that
// never answers at all (APP-591). The request stays the wallet's to answer;
// the app keeps pointing at its target and never queues a second one behind it.
describe('useAppOrchestration — a switch the wallet has not answered', () => {
  // /earn with the wallet moved to Polygon, then Savings: one switch goes out
  // and the wallet sits on it.
  function parkWithUnansweredSwitch() {
    const view = mount();
    walletEmitsChainChange(POLYGON);
    view.refresh();
    mockPathname = '/earn/savings';
    view.refresh();
    expect(mockSwitchChain).toHaveBeenCalledTimes(1);
    expect(pendingSwitchState).toEqual({ from: POLYGON, to: TENDERLY });
    mockSwitchChain.mockClear();
    mockNavigate.mockClear();
    return view;
  }

  it('keeps pointing at the target on the next module, without asking again', () => {
    const { refresh } = parkWithUnansweredSwitch();
    mockPathname = '/earn';
    refresh();

    mockPathname = '/earn/rewards/0xabc';
    mockRewardContracts = [{ contractAddress: '0xabc' }];
    refresh();

    // Judged against the target the request is still waiting on: the reward
    // route stays (its page resolves on that same chain) and no second prompt
    // queues behind the first.
    expect(pendingSwitchState).toEqual({ from: POLYGON, to: TENDERLY });
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('falls back home when the user then refuses the waiting request', () => {
    const { refresh } = parkWithUnansweredSwitch();
    mockPathname = '/stake';
    refresh();
    expect(mockSwitchChain).not.toHaveBeenCalled();

    // The wallet's answer to the Savings request arrives on Stake: no.
    act(() => switchMutation.onError?.());
    refresh();

    expect(pendingSwitchState).toBeUndefined();
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(redirectedHome()).toBe(true);
  });

  it('settles on the target when the wallet finally moves there', () => {
    const { refresh } = parkWithUnansweredSwitch();
    mockPathname = '/stake';
    refresh();

    walletEmitsChainChange(TENDERLY);
    refresh();

    // (The provider ends the wait on the move; NetworkSwitchContext.test.)
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(redirectedHome()).toBe(false);
  });

  // Only a link's `network=` switch can target a chain a later module can't
  // run on. Its wait ends on that module, which is judged against the wallet's
  // real chain — but the request is still out, so nothing is stacked on it.
  it('releases a target the next module cannot use, and redirects rather than stacking a request', () => {
    const { refresh } = mount();
    walletEmitsChainChange(POLYGON);
    refresh();
    search = new URLSearchParams('network=tenderlybase');
    refresh();
    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: BASE });
    expect(pendingSwitchState).toEqual({ from: POLYGON, to: BASE });
    mockSwitchChain.mockClear();
    mockNavigate.mockClear();

    mockPathname = '/stake'; // mainnet only
    refresh();

    expect(pendingSwitchState).toBeUndefined();
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(redirectedHome()).toBe(true);
  });

  it('keeps a wallet whose chain the next module runs on when the target is released', () => {
    // The release lands a render after the navigation. The render that sees
    // the new route must already judge it against the wallet's chain, not the
    // released target, or it redirects a wallet that was fine where it was.
    const { refresh } = mount();
    search = new URLSearchParams('network=tenderlybase');
    refresh();
    expect(pendingSwitchState).toEqual({ from: TENDERLY, to: BASE });
    mockSwitchChain.mockClear();
    mockNavigate.mockClear();

    mockPathname = '/stake'; // mainnet only, and the wallet is on it
    refresh();

    expect(pendingSwitchState).toBeUndefined();
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('leaves the switching flags alone on a navigation', () => {
    // In-place flows (Portfolio supply, Pendle redeem) raise `isAutoSwitching`
    // for switches of their own; a navigation must not pull it out from under
    // them.
    const { refresh } = parkWithUnansweredSwitch();
    mockSetIsAutoSwitching.mockClear();
    mockSetIsSwitchingNetwork.mockClear();

    mockPathname = '/portfolio';
    refresh();

    expect(mockSetIsAutoSwitching).not.toHaveBeenCalled();
    expect(mockSetIsSwitchingNetwork).not.toHaveBeenCalled();
  });
});

// `?network=` was the app's chain: it both named the current one and, by being
// written, performed the switch. It is retired as state, but an incoming one is
// still honoured — once — so links minted while it was live keep working. These
// pin that it is spent rather than obeyed.
describe('useAppOrchestration — the retired network param', () => {
  it('honours an incoming network param once and strips it', () => {
    mockPathname = '/earn';
    search = new URLSearchParams('network=tenderlybase');

    mount();

    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: BASE });
    expect(search.get('network')).toBeNull();
  });

  it('strips a param it cannot resolve rather than leaving it to look live', () => {
    search = new URLSearchParams('network=polygon');

    mount();

    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(search.get('network')).toBeNull();
  });

  it('does not act on the param a second time when it reappears', () => {
    search = new URLSearchParams('network=tenderlybase');
    const { refresh } = mount();
    expect(mockSwitchChain).toHaveBeenCalledTimes(1);
    mockSwitchChain.mockClear();

    // A stale link re-pasted, or a redirect carrying the old search through.
    // The param has had its chance; obeying it again would let a URL keep
    // overruling the wallet, which is the behaviour being retired.
    search = new URLSearchParams('network=tenderlybase');
    refresh();

    expect(mockSwitchChain).not.toHaveBeenCalled();
  });

  // The param used to be re-read on connect, which is what made a link opened
  // cold survive the wallet attaching. Honouring it before the connection
  // settles would spend it against the config chain and let the reconnect
  // overrule it a beat later.
  it('waits for the connection to settle before spending the param', () => {
    search = new URLSearchParams('network=tenderlybase');
    mockConnectionStatus = 'reconnecting';

    const { refresh } = mount();
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(search.get('network')).toBe('tenderlybase');

    mockConnectionStatus = 'connected';
    refresh();

    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: BASE });
    expect(search.get('network')).toBeNull();
  });

  it('leaves the wallet alone when the param already names its chain', () => {
    search = new URLSearchParams('network=tenderlymainnet');

    mount();

    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(search.get('network')).toBeNull();
  });

  // A link naming a chain the module can't run on. Obeying it would switch the
  // wallet there and have the route guard switch it straight back one render
  // later — two prompts for nothing. The guard's resolution stands; the param
  // is still spent.
  it('spends, without switching, a param naming a chain the module cannot use', () => {
    mockPathname = '/stake';
    search = new URLSearchParams('network=tenderlybase');

    mount();

    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(search.get('network')).toBeNull();
  });

  // Opened cold with no wallet attached: the param is honoured against the
  // config chain so reads are right, and asked of the wallet once more when it
  // connects on a different chain — the link's chain wins over the wallet's
  // default, which is what the old onConnect re-read did.
  it('asks the wallet for the link chain once it connects after a cold load', () => {
    mockPathname = '/earn';
    search = new URLSearchParams('network=tenderlybase');
    mockConnectionStatus = 'disconnected';
    mockWalletChainId = undefined;

    const { refresh } = mount();
    expect(mockSwitchChain).toHaveBeenCalledTimes(1);
    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: BASE });
    expect(search.get('network')).toBeNull();
    mockSwitchChain.mockClear();

    mockConnectionStatus = 'connected';
    mockWalletChainId = TENDERLY;
    refresh();

    expect(mockSwitchChain).toHaveBeenCalledTimes(1);
    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: BASE });
    mockSwitchChain.mockClear();

    // Once. A later wallet-side change is the user's and is not answered.
    refresh();
    expect(mockSwitchChain).not.toHaveBeenCalled();
  });

  it('does not re-ask when the wallet connects already on the link chain', () => {
    mockPathname = '/earn';
    search = new URLSearchParams('network=tenderlybase');
    mockConnectionStatus = 'disconnected';
    mockWalletChainId = undefined;

    const { refresh } = mount();
    mockSwitchChain.mockClear();

    mockConnectionStatus = 'connected';
    mockWalletChainId = BASE;
    mockConfigChainId = BASE;
    refresh();

    expect(mockSwitchChain).not.toHaveBeenCalled();
  });
});

// A cold reload with a persisted L2 session. wagmi rehydrates `connections`
// from storage with connector STUBS and reports `reconnecting`; the wallet
// chain is already readable, but nothing can be asked of the wallet yet —
// `switchChain` on the stub throws. Acting before the connection settles
// would spend the visit's one switch chance on that throw and bounce home.
describe('useAppOrchestration — reload with a persisted L2 session', () => {
  it('waits for the reconnect to settle before asking for the module chain (PR review)', () => {
    mockPathname = '/stake';
    mockConnectionStatus = 'reconnecting';
    mockWalletChainId = BASE;
    mockConfigChainId = BASE;

    const { refresh } = mount();
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(redirectedHome()).toBe(false);

    mockConnectionStatus = 'connected';
    refresh();

    expect(mockSwitchChain).toHaveBeenCalledTimes(1);
    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: TENDERLY });
    expect(redirectedHome()).toBe(false);
  });
});

// A page transition writes the location a render before the outlet swaps, and
// `useAppSearchParams` reads the COMMITTED match (APP-562): for that render the
// pathname (and the intent derived from it) belongs to the incoming page while
// the search params still belong to the outgoing one.
describe('useAppOrchestration — search params mid-transition', () => {
  it('skips the redundant validation pass while the outlet lags the pathname', () => {
    const { refresh } = mount();
    expect(mockValidateSearchParams).toHaveBeenCalledWith(expect.anything(), Intent.BALANCES_INTENT);
    mockValidateSearchParams.mockClear();

    // /earn -> /stake, outlet still on /earn. The write would be correct even
    // here (the functional setter reads the live location), but the commit
    // re-runs it a render later, so this pass is skipped rather than doubled.
    mockPathname = '/stake';
    mockCommittedPathname = '/earn';
    refresh();
    expect(mockValidateSearchParams).not.toHaveBeenCalled();

    // The commit swaps the outlet and hands the hook the new page's search:
    // exactly one validation, under the new intent.
    mockCommittedPathname = undefined;
    search = new URLSearchParams();
    refresh();
    expect(mockValidateSearchParams).toHaveBeenCalledTimes(1);
    expect(mockValidateSearchParams).toHaveBeenCalledWith(expect.anything(), Intent.STAKE_INTENT);
  });

  it('does not spend a network param the outgoing page carried once the wallet settles mid-transition', () => {
    mockConnectionStatus = 'reconnecting';
    search = new URLSearchParams('network=tenderlybase');
    const { refresh } = mount();
    expect(mockSwitchChain).not.toHaveBeenCalled();

    // The wallet connects while /earn?network=tenderlybase is on its way out
    // to /stake: the location has already dropped the param, only the
    // committed (outgoing) match still carries it. Not honoured.
    mockConnectionStatus = 'connected';
    mockPathname = '/stake';
    mockCommittedPathname = '/earn';
    mockLocationSearch = {};
    refresh();
    expect(mockSwitchChain).not.toHaveBeenCalled();
    expect(search.get('network')).toBe('tenderlybase');

    // Settled on /stake with its own (empty) search: nothing to honour.
    mockCommittedPathname = undefined;
    mockLocationSearch = undefined;
    search = new URLSearchParams();
    refresh();
    expect(mockSwitchChain).not.toHaveBeenCalled();
  });

  // The same skew between two routes that share an intent (one reward contract
  // to another): an intent comparison cannot tell the transition is in flight,
  // so the effect has to read the param off the location itself.
  it('does not spend a network param mid-transition between same-intent routes', () => {
    mockConnectionStatus = 'reconnecting';
    mockPathname = '/earn/rewards/0xabc';
    search = new URLSearchParams('network=tenderlybase');
    const { refresh } = mount();
    expect(mockSwitchChain).not.toHaveBeenCalled();

    mockConnectionStatus = 'connected';
    mockPathname = '/earn/rewards/0xdef';
    mockCommittedPathname = '/earn/rewards/0xabc';
    mockLocationSearch = {};
    refresh();
    expect(mockSwitchChain).not.toHaveBeenCalled();

    mockCommittedPathname = undefined;
    mockLocationSearch = undefined;
    search = new URLSearchParams();
    refresh();
    expect(mockSwitchChain).not.toHaveBeenCalled();
  });

  // The counterpart: a link the user actually opened is honoured off the
  // location as soon as the wallet settles, even if the outlet has not caught
  // up yet.
  it('honours a network param the current URL carries even while the outlet lags', () => {
    mockConnectionStatus = 'reconnecting';
    mockPathname = '/portfolio';
    search = new URLSearchParams();
    const { refresh } = mount();

    // /portfolio -> /earn?network=tenderlybase (Earn runs on Base; Stake
    // would not, and the route chain guard would refuse the switch instead).
    mockConnectionStatus = 'connected';
    mockPathname = '/earn';
    mockCommittedPathname = '/portfolio';
    mockLocationSearch = { network: 'tenderlybase' };
    refresh();
    expect(mockSwitchChain).toHaveBeenCalledWith({ chainId: BASE });
  });
});

describe('useAppOrchestration — page-load notifications', () => {
  const region = (isRegionRestricted: boolean): GeoConfigContextValue => ({
    config: { ...FALLBACK_CONFIG, countryCode: 'US' },
    isLoading: false,
    error: null,
    isModuleEnabled: () => false,
    getModuleRestrictionReason: () => undefined,
    isRegionRestricted,
    isRegionVerified: true,
    isCookieBannerRequired: false
  });

  beforeEach(() => localStorage.clear());

  it('holds them until the region is known', () => {
    const { refresh } = mount();
    expect(mockGovernanceToast).toHaveBeenLastCalledWith(false);

    mockGeo = region(false);
    refresh();
    expect(mockGovernanceToast).toHaveBeenLastCalledWith(true);
  });

  it('holds them until the limited access modal is dismissed', () => {
    mockGeo = region(true);
    mount();
    expect(mockGovernanceToast).toHaveBeenLastCalledWith(false);

    act(() => recordLimitedAccessDismissal('US'));
    expect(mockGovernanceToast).toHaveBeenLastCalledWith(true);
  });

  it('shows each one once when a late lookup brings up the modal after them', () => {
    vi.useFakeTimers();
    const shown = () => mockToast.mock.calls.map(([, options]) => options.id);
    try {
      // The first lookup failed: restricted, but not verified, so no modal is due.
      mockIsSafeWallet = true;
      mockGeo = { ...region(true), config: FALLBACK_CONFIG, isRegionVerified: false };
      const { refresh } = mount();
      act(() => vi.advanceTimersByTime(1000));
      expect(shown()).toEqual(['safe-app-toast', 'governance-migration-toast']);

      // The retry finds a restricted region, and the user dismisses the modal.
      mockGeo = region(true);
      refresh();
      expect(mockGovernanceToast).toHaveBeenLastCalledWith(false);
      act(() => recordLimitedAccessDismissal('US'));
      expect(mockGovernanceToast).toHaveBeenLastCalledWith(true);
      act(() => vi.advanceTimersByTime(5000));
      expect(shown()).toEqual(['safe-app-toast', 'governance-migration-toast']);
    } finally {
      vi.useRealTimers();
    }
  });
});
