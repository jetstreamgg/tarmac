import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_LOADER_PLAYED_KEY, AppLoaderOverlay, appLoaderRevealClasses, useAppLoader } from './AppLoader';
import { readPortfolioDecision, writePortfolioDecision } from '@/lib/portfolioDecisionCache';

const ADDRESS = '0x00000000000000000000000000000000000000aa';

const h = vi.hoisted(() => ({
  status: 'disconnected' as string,
  address: undefined as string | undefined,
  acceptedTerms: false,
  pathname: '/portfolio',
  navigate: undefined as ReturnType<typeof vi.fn> | undefined,
  onConnectCallbacks: [] as ((data: { address: string; isReconnected: boolean }) => void)[],
  marketplace: {
    rows: [],
    isPositionsLoading: true,
    isPositionsError: false
  } as {
    rows: { position?: { totalUsd: number } }[];
    maturedRows?: { position?: { totalUsd: number }; claimable?: boolean }[];
    isPositionsLoading: boolean;
    isPositionsError: boolean;
  },
  balances: { balances: [] as { amountUsd: number }[], isLoading: true, isFetched: false, isError: false },
  geoLoading: false,
  geoRestricted: false,
  txModalOpen: false,
  // The mocked motion.div parks its onAnimationComplete here so tests can
  // finish the active timeline segment on demand.
  completeCover: undefined as (() => void) | undefined
}));

vi.mock('wagmi', () => ({
  useConnection: () => ({ status: h.status, address: h.address }),
  useConnectionEffect: (config: {
    onConnect?: (data: { address: string; isReconnected: boolean }) => void;
  }) => {
    if (config.onConnect) h.onConnectCallbacks.push(config.onConnect);
  }
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => h.navigate!,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: h.pathname } })
}));
vi.mock('@/modules/ui/context/ConnectedContext', () => ({
  useConnectedContext: () => ({ isConnectedAndAcceptedTerms: h.acceptedTerms })
}));
vi.mock('@/modules/ui/context/TransactionContext', () => ({
  useTransaction: () => ({ isModalOpen: h.txModalOpen })
}));
vi.mock('@/hooks', () => ({
  useEarnMarketplace: () => ({
    ...h.marketplace,
    positionRows: [...h.marketplace.rows, ...(h.marketplace.maturedRows ?? [])]
  })
}));
vi.mock('@/modules/portfolio/hooks/useStablecoinBalances', () => ({
  useStablecoinBalances: () => h.balances
}));
vi.mock('@/modules/geo-config', () => ({
  useGeoConfig: () => ({ isModuleEnabled: () => !h.geoRestricted, isLoading: h.geoLoading })
}));
vi.mock('motion/react', () => ({
  motion: {
    div: ({
      onAnimationComplete,
      children
    }: {
      onAnimationComplete?: () => void;
      children?: React.ReactNode;
    }) => {
      h.completeCover = onAnimationComplete;
      return <div>{children}</div>;
    }
  }
}));
vi.mock('@/modules/icons/IllustrationSkyLogomark', () => ({
  IllustrationSkyLogomark: () => <span data-testid="logomark" />
}));

/** The loader as Layout composes it: reveal classes + overlay off one hook. */
function Harness() {
  const { phase, coverMode, released, revealAnimated, endCover } = useAppLoader();
  return (
    <>
      <div data-testid="content" className={appLoaderRevealClasses(phase, 'content', revealAnimated)} />
      <div data-testid="chrome" className={appLoaderRevealClasses(phase, 'chrome', revealAnimated)} />
      <AppLoaderOverlay phase={phase} mode={coverMode} released={released} onCoverEnd={endCover} />
    </>
  );
}

const rerenderHarness = (rerender: (ui: React.ReactElement) => void) => rerender(<Harness />);

const fireConnect = (isReconnected = false) =>
  act(() => h.onConnectCallbacks.forEach(cb => cb({ address: ADDRESS, isReconnected })));

const connectManually = (rerender: (ui: React.ReactElement) => void) => {
  h.status = 'connected';
  h.address = ADDRESS;
  h.acceptedTerms = true;
  fireConnect(false);
  rerenderHarness(rerender);
};

const settleEmptyWallet = () => {
  h.marketplace = { rows: [], isPositionsLoading: false, isPositionsError: false };
  h.balances = { balances: [], isLoading: false, isFetched: true, isError: false };
};

const settleFundedWallet = () => {
  h.marketplace = {
    rows: [{ position: { totalUsd: 5000 } }],
    isPositionsLoading: false,
    isPositionsError: false
  };
  h.balances = { balances: [], isLoading: false, isFetched: true, isError: false };
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  h.status = 'disconnected';
  h.address = undefined;
  h.acceptedTerms = false;
  h.pathname = '/portfolio';
  h.navigate = vi.fn();
  h.onConnectCallbacks = [];
  h.marketplace = { rows: [], isPositionsLoading: true, isPositionsError: false };
  h.balances = { balances: [], isLoading: true, isFetched: false, isError: false };
  h.geoLoading = false;
  h.geoRestricted = false;
  h.txModalOpen = false;
  h.completeCover = undefined;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useAppLoader', () => {
  it('covers from first paint when a first-visit wallet is reconnecting', () => {
    h.status = 'reconnecting';
    render(<Harness />);
    expect(screen.getByTestId('app-loader')).toBeTruthy();
    expect(screen.getByTestId('content').className).toBe('pointer-events-none opacity-0');
    expect(screen.getByTestId('chrome').className).toBe('pointer-events-none opacity-0');
    expect(localStorage.getItem(APP_LOADER_PLAYED_KEY)).not.toBeNull();
  });

  it('stays off when the browser already holds a cached portfolio decision', () => {
    h.status = 'reconnecting';
    writePortfolioDecision(ADDRESS, { outcome: 'none', tab: 'supplied' });
    render(<Harness />);
    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(screen.getByTestId('content').className).toBe('');
  });

  it('the entry gate stays off once it has ever played in this browser', () => {
    h.status = 'reconnecting';
    localStorage.setItem(APP_LOADER_PLAYED_KEY, '123');
    render(<Harness />);
    expect(screen.queryByTestId('app-loader')).toBeNull();
  });

  it('a new address still gets the held cover in a browser that already played', () => {
    // The played flag is per browser, but the fetch and sort are per wallet:
    // an address with no cached decision is covered on its manual connect.
    localStorage.setItem(APP_LOADER_PLAYED_KEY, '123');
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(screen.getByTestId('app-loader')).toBeTruthy();
  });

  it('stays off for a plain disconnected visit', () => {
    render(<Harness />);
    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(screen.getByTestId('content').className).toBe('');
    expect(screen.getByTestId('chrome').className).toBe('');
  });

  it('an entry-gate play reveals when its fixed timeline completes', () => {
    h.status = 'reconnecting';
    render(<Harness />);
    expect(screen.getByTestId('app-loader')).toBeTruthy();

    act(() => h.completeCover?.());

    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(screen.getByTestId('content').className).toBe('animate-app-loader-content-reveal');
    expect(screen.getByTestId('chrome').className).toBe('animate-app-loader-chrome-reveal');
  });

  it('plays a held cover on a manual first connect, after terms are accepted', () => {
    const { rerender } = render(<Harness />);
    expect(screen.queryByTestId('app-loader')).toBeNull();

    connectManually(rerender);

    expect(screen.getByTestId('app-loader')).toBeTruthy();
    expect(localStorage.getItem(APP_LOADER_PLAYED_KEY)).not.toBeNull();
  });

  it('holds the cover while terms are pending, arms once they are accepted', () => {
    const { rerender } = render(<Harness />);
    h.status = 'connected';
    h.address = ADDRESS;
    fireConnect(false);
    rerenderHarness(rerender);
    expect(screen.queryByTestId('app-loader')).toBeNull();

    h.acceptedTerms = true;
    rerenderHarness(rerender);
    expect(screen.getByTestId('app-loader')).toBeTruthy();
  });

  it('never treats wagmi auto-reconnect as a manual connect', () => {
    const { rerender } = render(<Harness />);
    h.status = 'connected';
    h.address = ADDRESS;
    h.acceptedTerms = true;
    fireConnect(true);
    rerenderHarness(rerender);
    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('sorts an empty wallet from /portfolio to /earn under the cover, then releases', () => {
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(screen.getByTestId('app-loader')).toBeTruthy();

    settleEmptyWallet();
    // The settle only applies after the minimum hold has elapsed.
    act(() => vi.advanceTimersByTime(1200));
    rerenderHarness(rerender);

    // viewTransition: false — the swap must not flash above the cover/scrim (APP-515).
    expect(h.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/earn', replace: true, viewTransition: false })
    );
    expect(readPortfolioDecision(ADDRESS)).toMatchObject({ outcome: 'simulate', tab: 'idle' });

    // Release → exit timeline → reveal.
    act(() => h.completeCover?.());
    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(screen.getByTestId('content').className).toBe('animate-app-loader-content-reveal');
  });

  it('keeps a wallet holding a funded matured position on /portfolio, where its Claim card is', () => {
    const { rerender } = render(<Harness />);
    connectManually(rerender);

    h.marketplace = {
      rows: [],
      maturedRows: [{ position: { totalUsd: 3000 }, claimable: true }],
      isPositionsLoading: false,
      isPositionsError: false
    };
    h.balances = { balances: [{ amountUsd: 5000 }], isLoading: false, isFetched: true, isError: false };
    act(() => vi.advanceTimersByTime(1200));
    rerenderHarness(rerender);

    expect(h.navigate).not.toHaveBeenCalled();
    expect(readPortfolioDecision(ADDRESS)).toMatchObject({ outcome: 'none', tab: 'supplied' });
  });

  it('keeps a funded wallet on /portfolio: cache written, no navigation', () => {
    const { rerender } = render(<Harness />);
    connectManually(rerender);

    settleFundedWallet();
    act(() => vi.advanceTimersByTime(1200));
    rerenderHarness(rerender);

    expect(h.navigate).not.toHaveBeenCalled();
    expect(readPortfolioDecision(ADDRESS)).toMatchObject({ outcome: 'none', tab: 'supplied' });
  });

  it('keeps a funded wallet on /portfolio in a restricted region too (APP-737)', () => {
    h.geoRestricted = true;
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    settleFundedWallet();
    rerenderHarness(rerender);
    act(() => vi.advanceTimersByTime(1500));

    expect(h.navigate).not.toHaveBeenCalled();
    expect(readPortfolioDecision(ADDRESS)).toMatchObject({ outcome: 'none', tab: 'supplied' });
  });

  it('keeps the cover up until the region is known', () => {
    h.geoLoading = true;
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    settleFundedWallet();
    rerenderHarness(rerender);
    act(() => vi.advanceTimersByTime(1500));
    expect(readPortfolioDecision(ADDRESS)).toBeNull();

    h.geoLoading = false;
    rerenderHarness(rerender);
    expect(readPortfolioDecision(ADDRESS)).toMatchObject({ outcome: 'none' });
  });

  it('never sorts away from a non-home surface', () => {
    h.pathname = '/earn/savings';
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(screen.getByTestId('app-loader')).toBeTruthy();

    settleEmptyWallet();
    act(() => vi.advanceTimersByTime(1200));
    rerenderHarness(rerender);

    expect(h.navigate).not.toHaveBeenCalled();
    // The visual play and the cache write still happen.
    expect(readPortfolioDecision(ADDRESS)).not.toBeNull();
  });

  it('a cached decision sorts instantly on manual connect, without a cover', () => {
    writePortfolioDecision(ADDRESS, { outcome: 'none', tab: 'supplied' });
    h.pathname = '/earn';
    const { rerender } = render(<Harness />);
    connectManually(rerender);

    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(h.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/portfolio', replace: true, viewTransition: false })
    );
  });

  it('the instant sort re-fires on a repeat connect to the same target', () => {
    // Regression: the target was a bare string in state, so a reconnect that
    // resolved to the same landing was identity-equal and never re-ran the
    // navigation effect.
    writePortfolioDecision(ADDRESS, { outcome: 'none', tab: 'supplied' });
    h.pathname = '/earn';
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(h.navigate).toHaveBeenCalledTimes(1);

    // The user walks back to /earn, disconnects, reconnects the same wallet.
    fireConnect(false);
    rerenderHarness(rerender);
    expect(h.navigate).toHaveBeenCalledTimes(2);
    expect(h.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ to: '/portfolio' }));
  });

  it('a settle whose live address changed since the connect neither writes nor sorts', () => {
    // The account switched (e.g. in the wallet, behind the terms modal) after
    // the connect armed the job: the live queries now hold the new address's
    // totals, which must not be cached under the address that connected.
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(screen.getByTestId('app-loader')).toBeTruthy();

    h.address = '0x00000000000000000000000000000000000000bb';
    settleFundedWallet();
    act(() => vi.advanceTimersByTime(1200));
    rerenderHarness(rerender);

    expect(readPortfolioDecision(ADDRESS)).toBeNull();
    expect(h.navigate).not.toHaveBeenCalled();
    // The cover still releases rather than hanging until the cap.
    act(() => h.completeCover?.());
    expect(screen.queryByTestId('app-loader')).toBeNull();
  });

  it('a cached decision that matches the surface does nothing at all', () => {
    writePortfolioDecision(ADDRESS, { outcome: 'none', tab: 'supplied' });
    h.pathname = '/portfolio';
    const { rerender } = render(<Harness />);
    connectManually(rerender);

    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('the cap releases a wedged sort without navigating', () => {
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(screen.getByTestId('app-loader')).toBeTruthy();

    // Queries never settle; the cap fires and the cover exits anyway.
    act(() => vi.advanceTimersByTime(8000));
    rerenderHarness(rerender);
    act(() => h.completeCover?.());

    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(h.navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('content').className).toBe('animate-app-loader-content-reveal');
  });

  it('the shell rewrites the settled decision on any route, without a connect', () => {
    h.status = 'connected';
    h.address = ADDRESS;
    h.pathname = '/stake';
    const { rerender } = render(<Harness />);
    expect(readPortfolioDecision(ADDRESS)).toBeNull();

    settleFundedWallet();
    rerenderHarness(rerender);

    expect(readPortfolioDecision(ADDRESS)).toMatchObject({ outcome: 'none', tab: 'supplied' });
    expect(screen.queryByTestId('app-loader')).toBeNull();
  });

  it('the shell writer skips settles that carry a source error', () => {
    h.status = 'connected';
    h.address = ADDRESS;
    const { rerender } = render(<Harness />);

    h.marketplace = { rows: [], isPositionsLoading: false, isPositionsError: true };
    h.balances = { balances: [], isLoading: false, isFetched: true, isError: false };
    rerenderHarness(rerender);

    expect(readPortfolioDecision(ADDRESS)).toBeNull();
  });

  it('the shell writer waits for the fetch cycle before writing', () => {
    // Sources read settled on the very first render (the enable-flip frame):
    // no loading was ever observed for this address and the balances query
    // has never fetched under its key, so an empty-wallet write here would
    // cache a wallet whose queries have not even started.
    h.status = 'connected';
    h.address = ADDRESS;
    h.marketplace = { rows: [], isPositionsLoading: false, isPositionsError: false };
    h.balances = { balances: [], isLoading: false, isFetched: false, isError: false };
    render(<Harness />);
    expect(readPortfolioDecision(ADDRESS)).toBeNull();
  });

  it('the shell writer trusts a warm cache: a fetched query writes without a loading cycle', () => {
    // An account switched back to inside gcTime resolves from cache without
    // ever re-asserting isLoading — isFetched under the address's key is the
    // evidence the settled rows are real data, so the write still lands.
    h.status = 'connected';
    h.address = ADDRESS;
    settleFundedWallet();
    render(<Harness />);
    expect(readPortfolioDecision(ADDRESS)).toMatchObject({ outcome: 'none', tab: 'supplied' });
  });

  it('flags the document while covered, for surfaces mounted outside Layout', () => {
    // The toast stack in App.tsx hides off this attribute (globals.css).
    h.status = 'reconnecting';
    render(<Harness />);
    expect(document.documentElement.hasAttribute('data-app-loader-cover')).toBe(true);

    act(() => h.completeCover?.());

    expect(document.documentElement.hasAttribute('data-app-loader-cover')).toBe(false);
  });

  it('the watchdog reveals a cover whose timeline never completes', () => {
    h.status = 'reconnecting';
    render(<Harness />);
    expect(screen.getByTestId('app-loader')).toBeTruthy();

    // onAnimationComplete never fires (crashed subtree, dropped animation,
    // background tab): the watchdog forces the reveal.
    act(() => vi.advanceTimersByTime(2500));

    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(screen.getByTestId('content').className).toBe('animate-app-loader-content-reveal');
  });

  it('a failed source releases the cover without caching or sorting', () => {
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(screen.getByTestId('app-loader')).toBeTruthy();

    h.marketplace = { rows: [], isPositionsLoading: false, isPositionsError: true };
    h.balances = { balances: [], isLoading: false, isFetched: true, isError: false };
    act(() => vi.advanceTimersByTime(1200));
    rerenderHarness(rerender);
    act(() => h.completeCover?.());

    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(h.navigate).not.toHaveBeenCalled();
    expect(readPortfolioDecision(ADDRESS)).toBeNull();
  });

  it('never plays under prefers-reduced-motion', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(screen.queryByTestId('app-loader')).toBeNull();
  });

  it('a reveal under an open transaction modal skips the entrance animation (APP-515)', () => {
    // Connecting from inside the upgrade modal: the cover plays over the
    // modal's frosted scrim, so the content entrance behind the frost reads as
    // a flash of the page — the reveal lands static instead.
    h.pathname = '/earn';
    h.txModalOpen = true;
    const { rerender } = render(<Harness />);
    connectManually(rerender);
    expect(screen.getByTestId('app-loader')).toBeTruthy();

    settleEmptyWallet();
    act(() => vi.advanceTimersByTime(1200));
    rerenderHarness(rerender);
    act(() => h.completeCover?.());

    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(screen.getByTestId('content').className).toBe('');
    expect(screen.getByTestId('chrome').className).toBe('');

    // Latched: closing the modal later must not replay the entrance.
    h.txModalOpen = false;
    rerenderHarness(rerender);
    expect(screen.getByTestId('content').className).toBe('');
  });

  it('is one-shot per page load: never replays after revealing', () => {
    h.status = 'reconnecting';
    const { rerender } = render(<Harness />);
    act(() => h.completeCover?.());
    expect(screen.queryByTestId('app-loader')).toBeNull();

    // Even wiping the flags and firing a manual connect must not bring the
    // cover back within the same page load.
    localStorage.clear();
    connectManually(rerender);

    expect(screen.queryByTestId('app-loader')).toBeNull();
    expect(screen.getByTestId('content').className).toBe('animate-app-loader-content-reveal');
  });
});
