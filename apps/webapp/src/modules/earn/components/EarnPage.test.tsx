import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider
} from '@tanstack/react-router';
import { Intent } from '@/lib/enums';
import { EARN_OPPORTUNITIES_HASH } from '@/lib/routes';
import { buildRewardsProduct, type EarnProductRow, type RewardContract } from '@/hooks';

// Rows are injected; every product family's own data hook is out of scope here.
const marketplace = vi.hoisted(() => ({ rows: [] as unknown[], maturedRows: [] as unknown[] }));
vi.mock('@/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks')>();
  return {
    ...actual,
    useEarnMarketplace: () => ({
      rows: marketplace.rows,
      endedRewardPositions: ended.current.positions,
      maturedRows: marketplace.maturedRows,
      isLoading: false
    }),
    useUsdsDaiData: () => ({ data: undefined, isLoading: false })
  };
});

// Unrestricted by default; specs list the modules their region can't supply to.
const geo = vi.hoisted(() => ({ current: { isLoading: false }, restricted: [] as string[] }));
vi.mock('@/modules/geo-config', () => ({
  useGeoConfig: () => ({
    isModuleEnabled: (module: string) => !geo.restricted.includes(module),
    isLoading: geo.current.isLoading,
    isRegionVerified: true
  })
}));

// Ended reward farms the user still holds — the section's other source,
// read off the marketplace result beside the rows.
const ended = vi.hoisted(() => ({
  current: { positions: [] as unknown[] }
}));

vi.mock('@/modules/pendle/hooks/usePendleUsdValue', () => ({
  usePendleUsdValue: () => (_symbol: string, amount: number) => amount
}));

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return { ...actual, useChains: () => [{ id: 1, name: 'Ethereum' }], useChainId: () => 1 };
});

// Visual leaves with their own tests; stubbed so this spec is about the
// filter/count wiring rather than icon plumbing.
vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));
vi.mock('@/modules/ui/components/TokenIconStack', () => ({
  TokenIconStack: () => null,
  IconStack: () => null
}));
// The cards' own spec covers their labels; here, which products arrive restricted.
vi.mock('./EarnFeaturedCards', () => ({
  EarnFeaturedCards: ({
    rows,
    isSupplyRestricted
  }: {
    rows: EarnProductRow[];
    isSupplyRestricted: (row: EarnProductRow) => boolean;
  }) => (
    <ul data-testid="featured-stub">
      {rows.map(row => (
        <li key={row.id}>{`${row.id}:${isSupplyRestricted(row) ? 'view' : 'supply'}`}</li>
      ))}
    </ul>
  )
}));
vi.mock('./ProtocolLineageBadge', () => ({ ProtocolLineageBadge: () => null }));
vi.mock('@/utils', async importOriginal => {
  const actual = await importOriginal<typeof import('@/utils')>();
  return { ...actual, getChainIcon: () => null };
});

const { EarnPage } = await import('./EarnPage');

i18n.load('en', {});
i18n.activate('en');

const row = (id: string, over: Partial<EarnProductRow> = {}): EarnProductRow => ({
  id,
  kind: 'savings',
  intent: Intent.SAVINGS_INTENT,
  name: id,
  tokenSymbol: 'sUSDS',
  supplyTokens: ['USDS'],
  risk: 'low',
  riskProfile: 'savings',
  networks: [1],
  detailPath: `/earn/${id}`,
  rate: { value: 0.05, formatted: '5.00%' },
  rate30d: { value: 0.05, formatted: '5.00%' },
  isLoading: false,
  error: null,
  ...over
});

// Two supply tokens and two product kinds, so both dropdowns actually offer
// the values these specs filter by — the hook sanitizes away anything the
// table has no option for, which would silently make a filter a no-op.
const ROWS: EarnProductRow[] = [
  row('usds-a'),
  row('usds-b'),
  row('usdc-only', { supplyTokens: ['USDC'] }),
  row('advanced', { risk: 'advanced', supplyTokens: ['USDC'] }),
  row('vault-usdc', { kind: 'vault', supplyTokens: ['USDC'] })
];

function renderPage(initialPath = '/earn') {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const earnRoute = createRoute({ getParentRoute: () => rootRoute, path: '/earn', component: EarnPage });
  const router = createRouter({
    routeTree: rootRoute.addChildren([earnRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    // The app router's setting; the deep-link specs below exercise its hash
    // scrolling against the heading's anchor.
    scrollRestoration: true,
    parseSearch: searchStr => Object.fromEntries(new URLSearchParams(searchStr)),
    stringifySearch: search => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(search)) {
        if (value !== undefined && value !== null) params.set(key, String(value));
      }
      const str = params.toString();
      return str ? `?${str}` : '';
    }
  });
  render(
    <I18nProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nProvider>
  );
  return router;
}

const clearButton = () => screen.queryByTestId('earn-clear-filters');

beforeEach(() => {
  marketplace.rows = ROWS;
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(cleanup);

describe('EarnPage clear-filters control', () => {
  it('stays away while the list is unfiltered', async () => {
    renderPage();
    await screen.findByTestId('earn-opportunities');
    expect(clearButton()).toBeNull();
  });

  it('counts the rows a URL filter is holding back', async () => {
    // 5 rows, 3 supply USDC -> 2 hidden.
    renderPage('/earn?token=usdc');
    await screen.findByTestId('earn-opportunities');
    expect(clearButton()?.textContent).toContain('(2)');
  });

  it('counts every active filter together, not just the last one', async () => {
    // USDC narrows to 3, savings drops the vault -> 2 left, 3 hidden.
    renderPage('/earn?token=usdc&product=savings');
    await screen.findByTestId('earn-opportunities');
    expect(clearButton()?.textContent).toContain('(3)');
  });

  it('stays away when a filter is applied but hides nothing', async () => {
    // Every row is on mainnet, so this filter is a no-op — there is nothing to
    // escape from, and the control must not offer a "(0)".
    renderPage('/earn?chain=ethereum');
    await screen.findByTestId('earn-opportunities');
    expect(clearButton()).toBeNull();
  });

  it('appears when the filters hide the whole table', async () => {
    // The only vault supplies USDC, so USDS + vault matches nothing.
    renderPage('/earn?token=usds&product=vault');
    await screen.findByTestId('earn-opportunities');
    expect(clearButton()?.textContent).toContain('(5)');
  });

  it('appears for the risk filter, which lives in storage rather than the URL', async () => {
    localStorage.setItem('earnOpportunitiesFilters', JSON.stringify({ risk: ['advanced'] }));
    renderPage();
    await screen.findByTestId('earn-opportunities');
    expect(clearButton()?.textContent).toContain('(4)');
  });

  it('clears the URL filters and the stored risk together', async () => {
    localStorage.setItem('earnOpportunitiesFilters', JSON.stringify({ risk: ['advanced'] }));
    const router = renderPage('/earn?token=usdc');
    await screen.findByTestId('earn-opportunities');

    fireEvent.click(clearButton() as HTMLElement);

    await vi.waitFor(() => expect(clearButton()).toBeNull());
    expect(router.state.location.searchStr).toBe('');
    expect(JSON.parse(localStorage.getItem('earnOpportunitiesFilters') as string)).toEqual({ risk: [] });
  });
});

describe('EarnPage for a restricted region (APP-736)', () => {
  const ALL_EARN_MODULES = ['savings', 'rewards', 'expert', 'vaults', 'fixed'];
  const PRODUCTS: EarnProductRow[] = [
    row('savings', { rate: { value: 0.04, formatted: '4.00%' } }),
    row('rewards-spk', { kind: 'rewards', intent: Intent.REWARDS_INTENT }),
    row('vault-usdt', { kind: 'vault', intent: Intent.VAULTS_INTENT, supplyTokens: ['USDT'] }),
    row('fixed-susds', { kind: 'fixed', intent: Intent.FIXED_INTENT }),
    row('stusds', { kind: 'stusds', intent: Intent.EXPERT_INTENT, rate: { value: 0.09, formatted: '9.00%' } })
  ];
  const rowIds = () =>
    Array.from(document.querySelectorAll('[data-testid^="earn-row-"]')).map(el =>
      el.getAttribute('data-testid')!.replace('earn-row-', '')
    );
  const featured = () => screen.getByTestId('featured-stub').textContent;

  beforeEach(() => {
    marketplace.rows = PRODUCTS;
    marketplace.maturedRows = [];
    ended.current = { positions: [] };
    geo.restricted = ALL_EARN_MODULES;
  });
  afterEach(() => {
    geo.current = { isLoading: false };
    geo.restricted = [];
  });

  it('lists every product in one table, with no unavailable section', async () => {
    renderPage();
    await screen.findByTestId('earn-opportunities');

    expect(rowIds().sort()).toEqual(PRODUCTS.map(product => product.id).sort());
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.queryByText(/unavailable/i)).toBeNull();
  });

  it.each(PRODUCTS.map(product => [product.id, product.detailPath]))('opens %s', async (id, detailPath) => {
    const router = renderPage();
    fireEvent.click(await screen.findByTestId(`earn-row-${id}`));
    await waitFor(() => expect(router.state.location.pathname).toBe(detailPath));
  });

  it('filters and sorts the list as usual', async () => {
    renderPage('/earn?token=usdt');
    await screen.findByTestId('earn-opportunities');
    expect(rowIds()).toEqual(['vault-usdt']);
    expect(clearButton()?.textContent).toContain('(4)');
    cleanup();

    renderPage();
    fireEvent.click(await screen.findByTestId('earn-sort-rate'));
    await waitFor(() => expect(rowIds()[0]).toBe('stusds'));
    expect(rowIds().at(-1)).toBe('savings');
  });

  it('features every product as View, restricted per product', async () => {
    renderPage();
    await screen.findByTestId('earn-opportunities');
    expect(featured()).not.toContain(':supply');
    cleanup();

    geo.restricted = ['savings'];
    renderPage();
    await screen.findByTestId('earn-opportunities');
    expect(featured()).toContain('savings:view');
    expect(featured()).toContain('stusds:supply');
  });

  it('claims no restriction while the region is loading', async () => {
    geo.current = { isLoading: true };
    renderPage();
    await screen.findByTestId('earn-opportunities');
    expect(featured()).not.toContain(':view');
  });
});

describe('EarnPage deep-link anchor scroll', () => {
  const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
  const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

  beforeEach(() => {
    scrollSpy.mockClear();
    scrollToSpy.mockClear();
  });

  it('lands on the opportunities heading when the deep link carries the anchor', async () => {
    renderPage(`/earn?token=usdc#${EARN_OPPORTUNITIES_HASH}`);
    await screen.findByTestId('earn-opportunities');
    await vi.waitFor(() => expect(scrollSpy).toHaveBeenCalled());
    // Every scroll (the router's hash handling and the cold-load catch-up
    // both fire here — the mock never moves scrollY) targets the heading.
    for (const target of scrollSpy.mock.contexts) {
      expect((target as HTMLElement).id).toBe(EARN_OPPORTUNITIES_HASH);
    }
  });

  it('leaves a ?token= visit without the anchor at the top (back links, redirects)', async () => {
    renderPage('/earn?token=usdc');
    await screen.findByTestId('earn-opportunities');
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it('drops the anchor with the first filter edit, so clearing does not re-scroll', async () => {
    const router = renderPage(`/earn?token=usdc#${EARN_OPPORTUNITIES_HASH}`);
    await screen.findByTestId('earn-opportunities');
    await vi.waitFor(() => expect(scrollSpy).toHaveBeenCalled());
    const arrivalScrolls = scrollSpy.mock.calls.length;

    fireEvent.click(clearButton() as HTMLElement);

    await vi.waitFor(() => expect(clearButton()).toBeNull());
    expect(router.state.location.hash).toBe('');
    expect(scrollSpy).toHaveBeenCalledTimes(arrivalScrolls);
    // The filter write passes resetScroll: false, so the router's usual
    // scroll-to-top on the replace never runs — the viewport stays at the
    // table. The router resets with an options object; motion's height
    // measurement for the collapsing rows also calls `scrollTo`, positionally
    // and with the CURRENT offset (a restore, not a move), once its frame
    // runs — which it does now that the search commits asynchronously.
    for (const [first, second] of scrollToSpy.mock.calls) {
      expect(typeof first).not.toBe('object');
      expect(second).toBe(window.scrollY);
    }
  });

  it('scrolls again when a new deep link pushes onto an already-open /earn', async () => {
    const router = renderPage(`/earn?token=usdc#${EARN_OPPORTUNITIES_HASH}`);
    await screen.findByTestId('earn-opportunities');
    await vi.waitFor(() => expect(scrollSpy).toHaveBeenCalled());
    const arrivalScrolls = scrollSpy.mock.calls.length;

    // The wallet drawer while already on /earn: a push, unlike the filter
    // bar's in-place replaces.
    await act(() =>
      router.navigate({ to: '/earn', search: { token: 'USDS' }, hash: EARN_OPPORTUNITIES_HASH })
    );

    await vi.waitFor(() => expect(scrollSpy.mock.calls.length).toBeGreaterThan(arrivalScrolls));
  });
});

describe('EarnPage requires-action section', () => {
  // The marketplace's matured row: the registry's fixed descriptor, no live
  // market data, the held PT valued at par.
  const maturedRow = (positionUsd: number) =>
    row('fixed-0x9c56', {
      kind: 'fixed',
      intent: Intent.FIXED_INTENT,
      name: 'Fixed Yield',
      tokenSymbol: 'sUSDS',
      supplyTokens: ['USDS', 'USDC', 'sUSDS'],
      risk: 'moderate',
      riskProfile: 'fixed',
      detailPath: '/earn/fixed/pt-susds',
      maturity: 1700000000,
      address: '0x9C56' as `0x${string}`,
      status: 'matured',
      rate: { formatted: '—' },
      rate30d: { formatted: '—' },
      position: { totalUsd: positionUsd, byChain: { 1: positionUsd } },
      claimable: positionUsd > 0
    });
  const MATURED = [maturedRow(1200)];

  const SKY_FARM = {
    contractAddress: '0x0650CAF159C5A49f711e8169D4336ECB9b950275' as `0x${string}`,
    chainId: 1,
    supplyToken: { symbol: 'USDS' },
    rewardToken: { symbol: 'SKY' },
    name: 'Earn SKY'
  };
  const ENDED = {
    positions: [
      {
        // The marketplace hands over the registry descriptor a live farm row
        // would be built from.
        product: buildRewardsProduct(SKY_FARM as unknown as RewardContract, [1]),
        contract: SKY_FARM,
        balance: 15n * 10n ** 18n,
        tvlUsds: 9_630_000
      }
    ]
  };

  beforeEach(() => {
    marketplace.maturedRows = [];
    ended.current = { positions: [] };
    geo.current = { isLoading: false };
    geo.restricted = [];
  });

  it('keeps matured and ended positions where their modules are restricted: exiting never is', async () => {
    marketplace.maturedRows = MATURED;
    ended.current = ENDED as typeof ended.current;
    geo.restricted = ['fixed', 'rewards'];
    renderPage();
    await screen.findByText('Requires action');
    expect(screen.getByTestId('earn-requires-action-row-matured-0x9c56')).toBeTruthy();
    expect(
      screen.getByTestId('earn-requires-action-row-ended-0x0650caf159c5a49f711e8169d4336ecb9b950275')
    ).toBeTruthy();
  });

  it('stays hidden while the user holds nothing matured', async () => {
    // A matured market the wallet holds no PT in is still a marketplace row.
    marketplace.maturedRows = [maturedRow(0)];
    renderPage();
    await screen.findByText('Earn Opportunities');
    expect(screen.queryByTestId('earn-requires-action')).toBeNull();
  });

  it('lists a matured position with dashed market cells and the held value', async () => {
    marketplace.maturedRows = MATURED;
    renderPage();
    await screen.findByText('Requires action');

    const row = screen.getByTestId('earn-requires-action-row-matured-0x9c56');
    expect(row.textContent).toContain('Fixed Yield');
    expect(row.textContent).toContain('Matured');
    // 1,200 PT at par → $1.2K compact, like the opportunities table's positions.
    expect(row.textContent).toContain('$1.2K');
    // No live market data: rate/30d/tvl and the risk cell are dashes.
    expect(row.textContent).not.toContain('%');
  });

  it('respects the table filters like its sibling sections — one list, split in two', async () => {
    marketplace.maturedRows = MATURED;
    // The matured market is fixed-kind; a savings-only product filter hides it
    // and the section self-hides with it (the Portfolio card still claims).
    renderPage('/earn?product=savings');
    await screen.findByText('Earn Opportunities');
    expect(screen.queryByTestId('earn-requires-action')).toBeNull();
  });

  it('stays visible under a filter its registry attributes match', async () => {
    marketplace.maturedRows = MATURED;
    // The matured market accepted USDC while live, so a USDC filter keeps it.
    renderPage('/earn?token=usdc');
    await screen.findByText('Requires action');
    expect(screen.getByTestId('earn-requires-action-row-matured-0x9c56')).toBeTruthy();
  });

  it('lists an ended reward farm the user still holds, withdraw-only, after the matured rows', async () => {
    marketplace.maturedRows = MATURED;
    ended.current = ENDED as typeof ended.current;
    renderPage();
    await screen.findByText('Requires action');

    const row = screen.getByTestId(
      'earn-requires-action-row-ended-0x0650caf159c5a49f711e8169d4336ecb9b950275'
    );
    expect(row.textContent).toContain('SKY Rewards');
    expect(row.textContent).toContain('Ended');
    expect(row.textContent).toContain('$15');
    expect(row.textContent).toMatch(/\$9\.63m/i);
    expect(row.textContent).not.toContain('%');
    // A reward product carries no status ring (that is the matured-PT treatment).
    expect(row.innerHTML).not.toContain('statusSuccessRing');
    expect(screen.getByTestId('earn-requires-action-row-matured-0x9c56').innerHTML).toContain(
      'statusSuccessRing'
    );
    // Matured markets lead the section; ended farms follow.
    const section = screen.getByTestId('earn-requires-action');
    const ids = Array.from(section.querySelectorAll('[data-testid^="earn-requires-action-row-"]')).map(el =>
      el.getAttribute('data-testid')
    );
    expect(ids[0]).toBe('earn-requires-action-row-matured-0x9c56');
    expect(ids[1]).toContain('ended-');
  });

  it('hides an ended farm under a filter its registry attributes miss, like the matured rows', async () => {
    ended.current = ENDED as typeof ended.current;
    // The farm accepted USDS only, so a USDC filter drops it — and the section.
    renderPage('/earn?token=usdc');
    await screen.findByText('Earn Opportunities');
    expect(screen.queryByTestId('earn-requires-action')).toBeNull();
  });

  it('routes an ended farm row to its withdraw-only detail page', async () => {
    ended.current = ENDED as typeof ended.current;
    const router = renderPage();
    await screen.findByText('Requires action');

    fireEvent.click(
      screen.getByTestId('earn-requires-action-row-ended-0x0650caf159c5a49f711e8169d4336ecb9b950275')
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/earn/rewards/0x0650CAF159C5A49f711e8169D4336ECB9b950275')
    );
  });

  it('routes a row click to the matured market detail page, where the claim card lives', async () => {
    marketplace.maturedRows = MATURED;
    const router = renderPage();
    await screen.findByText('Requires action');

    fireEvent.click(screen.getByTestId('earn-requires-action-row-matured-0x9c56'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/earn/fixed/pt-susds'));
  });
});
