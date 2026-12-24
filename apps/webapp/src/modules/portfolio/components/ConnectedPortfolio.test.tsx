import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectedPortfolio } from './ConnectedPortfolio';
import {
  PORTFOLIO_DECISION_TTL_MS,
  readPortfolioDecision,
  writePortfolioDecision
} from '@/lib/portfolioDecisionCache';

const ADDRESS_A = '0x00000000000000000000000000000000000000aa';
const ADDRESS_B = '0x00000000000000000000000000000000000000bb';

// Mutable holders driving every data source; tests flip them and rerender.
// The row carries the full shape buildSuppliedView consumes.
const h = vi.hoisted(() => {
  const supplyRow = (totalUsd: number) => ({
    id: 'savings',
    name: 'Sky Savings Rate',
    tokenSymbol: 'USDS',
    kind: 'savings',
    intent: 'SAVINGS_INTENT',
    address: undefined as string | undefined,
    rate: { value: 0.045 as number | undefined },
    detailPath: '/earn/savings',
    supplyTokens: ['USDS'],
    networks: [1, 8453],
    position: { totalUsd, byChain: { 1: totalUsd } }
  });
  // A matured Pendle market the wallet still holds, as the marketplace hands it over.
  const maturedRow = (totalUsd: number) => ({
    ...supplyRow(totalUsd),
    id: 'fixed-0x9c56',
    name: 'Fixed Yield',
    tokenSymbol: 'sUSDS',
    kind: 'fixed',
    intent: 'FIXED_INTENT',
    address: '0x9c56',
    detailPath: '/earn/fixed/pt-susds',
    networks: [1],
    status: 'matured' as const,
    claimable: totalUsd > 0,
    rate: { value: undefined }
  });
  type Row = ReturnType<typeof supplyRow> & { status?: 'matured'; claimable?: boolean };
  return {
    supplyRow,
    maturedRow,
    address: '0x00000000000000000000000000000000000000aa' as string,
    marketplace: {
      rows: [] as Row[],
      maturedRows: [] as Row[],
      isLoading: true,
      isPositionsLoading: true,
      isPositionsError: false
    } as {
      rows: Row[];
      maturedRows: Row[];
      isLoading: boolean;
      isPositionsLoading: boolean;
      isPositionsError: boolean;
      /** Left out, it follows the rows. */
      hasPosition?: boolean | undefined;
      endedRewardPositions?: object[];
    },
    balances: {
      balances: [] as { symbol: string; chainId: number; amount: number; amountUsd: number }[],
      isLoading: true,
      isError: false
    },
    skyData: { data: undefined as Record<string, string> | undefined, isLoading: true },
    geo: { restricted: false, isLoading: false },
    // What the position resolver answers for Withdraw: a handler, or blocked (a Safe on another network).
    withdrawBlocked: false,
    positionActions: undefined as unknown
  };
});

vi.mock('wagmi', () => ({
  useChainId: () => 1,
  useChains: () => [{ id: 1, name: 'Ethereum' }],
  useConnection: () => ({ address: h.address, isConnected: true }),
  useEnsName: () => ({ data: undefined })
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn()
}));
vi.mock('@/hooks', () => ({
  useEarnMarketplace: () => {
    const positionRows = [...h.marketplace.rows, ...h.marketplace.maturedRows];
    return {
      hasPosition: h.marketplace.isPositionsLoading
        ? undefined
        : positionRows.some(row => row.position.totalUsd > 0),
      endedRewardPositions: [],
      ...h.marketplace,
      positionRows
    };
  },
  useOverallSkyData: () => ({ data: h.skyData.data, isLoading: h.skyData.isLoading })
}));
vi.mock('../hooks/usePortfolioPositionActions', () => {
  const SWITCH_BLOCKED = 'switch-blocked';
  return {
    SWITCH_BLOCKED,
    usePortfolioPositionActions: () => {
      h.positionActions = {
        resolveSupply: () => undefined,
        resolveWithdraw: () => (h.withdrawBlocked ? SWITCH_BLOCKED : () => undefined)
      };
      return h.positionActions;
    }
  };
});
vi.mock('../hooks/useStablecoinBalances', () => ({
  useStablecoinBalances: () => h.balances
}));
// APP-450: the earnings aggregator fires real queries (needs a QueryClient);
// this suite only exercises the decision plumbing, so stub it inert.
vi.mock('../hooks/useWalletEarnings', () => ({
  useWalletEarnings: () => ({
    protocols: [],
    combined: { totalEarnedUsd: 0, earnedThisMonthUsd: 0, missingFromTotal: [], missingFromMonth: [] },
    isLoading: true,
    window: { startSec: 0, endSec: 0 }
  })
}));
vi.mock('@/modules/geo-config/hooks/useGeoConfig', () => ({
  useGeoConfig: () => ({
    isModuleEnabled: () => !h.geo.isLoading && !h.geo.restricted,
    isLoading: h.geo.isLoading
  })
}));
vi.mock('@/utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/utils')>()),
  getChainIcon: () => <span data-testid="chain-icon" />
}));
vi.mock('@/components/product/FilterSelect', () => ({
  FilterSelect: () => <div data-testid="filter-select" />
}));
vi.mock('@/modules/ui/components/TokenIconStack', () => ({
  IconStack: () => <span data-testid="icon-stack" />
}));

// The suite exercises which callout/tab the page decides on, so the sections
// reduce to markers (the earnings card keeps its tab wiring and the banner its
// idleUsd prop, for assertions on the decision plumbing).
vi.mock('./SavingsTvlCallout', () => ({
  SavingsTvlCallout: () => <div data-testid="savings-tvl-callout" />
}));
vi.mock('./AllocateStablecoinsBanner', () => ({
  AllocateStablecoinsBanner: ({ idleUsd }: { idleUsd: number | undefined }) => (
    <div
      data-testid="allocate-stablecoins-banner"
      data-idle-usd={idleUsd === undefined ? 'loading' : String(idleUsd)}
    />
  )
}));
vi.mock('./StablecoinEarningsCard', () => ({
  StablecoinEarningsCard: ({
    tab,
    onTabChange,
    suppliedView,
    earnings,
    products
  }: {
    tab: string;
    onTabChange: (tab: string) => void;
    suppliedView: unknown;
    earnings: unknown;
    products: unknown[];
  }) => (
    <div
      data-testid="earnings-card"
      data-tab={tab}
      data-figures={JSON.stringify({ suppliedView, earnings, products })}
    >
      <button data-testid="pick-supplied-tab" onClick={() => onTabChange('supplied')} />
      <button data-testid="pick-idle-tab" onClick={() => onTabChange('idle')} />
    </div>
  )
}));
vi.mock('./PortfolioPositionsSection', () => ({
  PortfolioPositionsSection: ({ tab, positionActions }: { tab: string; positionActions: unknown }) => (
    <div
      data-testid="positions-section"
      data-tab={tab}
      data-shares-actions={positionActions === h.positionActions}
    />
  )
}));
vi.mock('./PortfolioRewardsSections', () => ({
  PortfolioRewardsSections: () => null
}));
vi.mock('./PortfolioTransactionsSection', () => ({
  PortfolioTransactionsSection: () => null
}));
vi.mock('./RestrictionBanner', () => ({
  RestrictionBanner: ({
    state,
    hasEndedFarm,
    hasBlockedWithdraw
  }: {
    state: string;
    hasEndedFarm: boolean;
    hasBlockedWithdraw: boolean;
  }) => (
    <div
      data-testid="restriction-banner"
      data-state={state}
      data-ended={hasEndedFarm}
      data-blocked={hasBlockedWithdraw}
    />
  )
}));
vi.mock('./PortfolioStatistics', () => ({
  PortfolioStatistics: () => <div data-testid="portfolio-statistics" />
}));

i18n.load('en', {});
i18n.activate('en');

const setLoading = () => {
  h.marketplace = {
    rows: [],
    maturedRows: [],
    isLoading: true,
    isPositionsLoading: true,
    isPositionsError: false
  };
  h.balances = { balances: [], isLoading: true, isError: false };
  h.skyData = { data: undefined, isLoading: true };
  h.geo = { restricted: false, isLoading: false };
};

const setSettled = ({ depositedUsd, idleUsd }: { depositedUsd: number; idleUsd: number }) => {
  h.marketplace = {
    rows: [h.supplyRow(depositedUsd)],
    maturedRows: [],
    isLoading: false,
    isPositionsLoading: false,
    isPositionsError: false
  };
  h.balances = {
    balances: idleUsd > 0 ? [{ symbol: 'USDS', chainId: 1, amount: idleUsd, amountUsd: idleUsd }] : [],
    isLoading: false,
    isError: false
  };
  h.skyData = { data: { skySavingsRatecRate: '0.045', skySavingsRateTvl: '2500000000' }, isLoading: false };
  h.geo = { restricted: false, isLoading: false };
};

const renderPage = () =>
  render(
    <I18nProvider i18n={i18n}>
      <ConnectedPortfolio key={h.address} />
    </I18nProvider>
  );

beforeEach(() => {
  localStorage.clear();
  h.address = ADDRESS_A;
  h.withdrawBlocked = false;
  setLoading();
});

afterEach(() => {
  cleanup();
});

describe('ConnectedPortfolio matured-position tab default', () => {
  it('defaults to Supplied when the only holding is a funded matured position', () => {
    setSettled({ depositedUsd: 0, idleUsd: 0 });
    h.marketplace.maturedRows = [h.maturedRow(500)];
    renderPage();
    expect(screen.getByTestId('positions-section').getAttribute('data-tab')).toBe('supplied');
    expect(readPortfolioDecision(ADDRESS_A)).toMatchObject({ tab: 'supplied' });
  });
});

describe('ConnectedPortfolio in a restricted region', () => {
  const banner = () => screen.queryByTestId('restriction-banner')?.getAttribute('data-state') ?? null;
  const expectNoPromo = () => {
    expect(screen.queryByTestId('savings-tvl-callout')).toBeNull();
    expect(screen.queryByTestId('allocate-stablecoins-banner')).toBeNull();
  };

  it('shows the same positions, totals, earnings and tab as an unrestricted region', () => {
    const snapshot = (restricted: boolean) => {
      localStorage.clear();
      setSettled({ depositedUsd: 5000, idleUsd: 20 });
      h.marketplace.maturedRows = [h.maturedRow(500)];
      h.geo.restricted = restricted;
      renderPage();
      const card = screen.getByTestId('earnings-card');
      const result = [card.dataset.figures, card.dataset.tab, readPortfolioDecision(ADDRESS_A)?.outcome];
      cleanup();
      return result;
    };

    const unrestricted = snapshot(false);
    expect(unrestricted[0]).toContain('"totalSupplied":5500');
    expect(snapshot(true)).toEqual(unrestricted);
  });

  it('says withdraw only with any position, dust and matured ones included', () => {
    setSettled({ depositedUsd: 0.5, idleUsd: 5000 });
    h.geo.restricted = true;
    renderPage();
    expect(banner()).toBe('withdraw-only');
    expectNoPromo();
    cleanup();

    setSettled({ depositedUsd: 0, idleUsd: 0 });
    h.marketplace.maturedRows = [h.maturedRow(500)];
    h.geo.restricted = true;
    renderPage();
    expect(banner()).toBe('withdraw-only');
  });

  it('tells the banner when a card cannot withdraw, from the resolver the cards use', () => {
    const blocked = () => screen.getByTestId('restriction-banner').dataset.blocked;
    setSettled({ depositedUsd: 5000, idleUsd: 0 });
    h.geo.restricted = true;
    renderPage();
    expect(blocked()).toBe('false');
    expect(screen.getByTestId('positions-section').dataset.sharesActions).toBe('true');
    cleanup();

    h.withdrawBlocked = true;
    renderPage();
    expect(blocked()).toBe('true');
    expect(screen.getByTestId('positions-section').dataset.sharesActions).toBe('true');
    cleanup();

    // A matured position has a Claim card, with no Withdraw to block.
    setSettled({ depositedUsd: 0, idleUsd: 0 });
    h.marketplace.maturedRows = [h.maturedRow(500)];
    h.geo.restricted = true;
    renderPage();
    expect(blocked()).toBe('false');
  });

  describe('default tab (the banner says "Your existing positions are listed below")', () => {
    const tab = () => screen.getByTestId('positions-section').getAttribute('data-tab');

    it('opens a holder on Supplied, however small the position', () => {
      setSettled({ depositedUsd: 0.5, idleUsd: 5000 });
      h.geo.restricted = true;
      renderPage();
      expect(banner()).toBe('withdraw-only');
      expect(tab()).toBe('supplied');
      expect(screen.getByTestId('earnings-card').getAttribute('data-tab')).toBe('supplied');
    });

    it('opens a holder on Supplied over a remembered Idle tab', () => {
      writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' });
      setSettled({ depositedUsd: 0.5, idleUsd: 5000 });
      h.geo.restricted = true;
      renderPage();
      expect(tab()).toBe('supplied');
    });

    it('lets the tab the holder picks in this visit win', () => {
      setSettled({ depositedUsd: 0.5, idleUsd: 5000 });
      h.geo.restricted = true;
      renderPage();
      fireEvent.click(screen.getByTestId('pick-idle-tab'));
      expect(tab()).toBe('idle');
    });

    it('keeps Idle for a restricted wallet with no listed position', () => {
      setSettled({ depositedUsd: 0, idleUsd: 5000 });
      h.geo.restricted = true;
      renderPage();
      expect(banner()).toBe('view-only');
      expect(tab()).toBe('idle');
    });

    it.each([
      ['a small position', () => {}, 'idle'],
      [
        'a remembered Idle tab',
        () => writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' }),
        'idle'
      ],
      [
        'a remembered Supplied tab',
        () => writePortfolioDecision(ADDRESS_A, { outcome: 'none', tab: 'supplied' }),
        'supplied'
      ]
    ])('leaves an unrestricted wallet as it was: %s', (_name, remember, expected) => {
      remember();
      setSettled({ depositedUsd: 0.5, idleUsd: 5000 });
      renderPage();
      expect(banner()).toBeNull();
      expect(tab()).toBe(expected);
    });
  });

  it('says view only without a position', () => {
    setSettled({ depositedUsd: 0, idleUsd: 5000 });
    h.geo.restricted = true;
    renderPage();
    expect(banner()).toBe('view-only');
    expectNoPromo();
  });

  it('turns view only once the last position is withdrawn', () => {
    setSettled({ depositedUsd: 5000, idleUsd: 0 });
    h.geo.restricted = true;
    const { rerender } = renderPage();
    expect(banner()).toBe('withdraw-only');

    h.marketplace = { ...h.marketplace, rows: [h.supplyRow(0)] };
    rerender(
      <I18nProvider i18n={i18n}>
        <ConnectedPortfolio key={h.address} />
      </I18nProvider>
    );
    expect(banner()).toBe('view-only');
  });

  it('holds the banner slot while positions load, with or without a cached promo', () => {
    h.geo.restricted = true;
    renderPage();
    expect(banner()).toBeNull();
    expect(screen.getByTestId('portfolio-banner-skeleton')).toBeTruthy();
    expectNoPromo();
    cleanup();

    writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' });
    renderPage();
    expect(banner()).toBeNull();
    expect(screen.getByTestId('portfolio-banner-skeleton')).toBeTruthy();
    expectNoPromo();
  });

  it('never calls a wallet view only while its positions are unknown', () => {
    setSettled({ depositedUsd: 0, idleUsd: 0 });
    h.geo.restricted = true;
    h.marketplace.hasPosition = undefined;
    renderPage();
    expect(banner()).toBeNull();
    expect(screen.queryByTestId('portfolio-banner-skeleton')).toBeNull();
    expectNoPromo();
  });

  // An ended farm has no row here, and L2 savings read $0 until their USDS value lands.
  it('says withdraw only, without pointing at cards, for a position that has none', () => {
    setSettled({ depositedUsd: 0, idleUsd: 0 });
    h.geo.restricted = true;
    h.marketplace.hasPosition = true;
    renderPage();
    expect(banner()).toBe('withdraw-only-unlisted');
    expect(screen.getByTestId('earnings-card').dataset.figures).toContain('"totalSupplied":0');
    cleanup();

    h.marketplace.isLoading = true;
    renderPage();
    expect(banner()).toBeNull();
    expect(screen.getByTestId('portfolio-banner-skeleton')).toBeTruthy();
  });

  it('tells the banner about an ended farm, and adds it to no card or total', () => {
    const ended = () => screen.getByTestId('restriction-banner').dataset.ended;
    const figures = () => screen.getByTestId('earnings-card').dataset.figures;
    setSettled({ depositedUsd: 100, idleUsd: 0 });
    h.geo.restricted = true;
    renderPage();
    expect([banner(), ended()]).toEqual(['withdraw-only', 'false']);
    const before = figures();
    cleanup();

    h.marketplace.endedRewardPositions = [{ balance: 5000n }];
    renderPage();
    expect([banner(), ended()]).toEqual(['withdraw-only', 'true']);
    expect(figures()).toBe(before);
    cleanup();

    setSettled({ depositedUsd: 0, idleUsd: 0 });
    h.geo.restricted = true;
    h.marketplace.hasPosition = true;
    h.marketplace.endedRewardPositions = [{ balance: 5000n }];
    renderPage();
    expect(banner()).toBe('withdraw-only-unlisted');
  });

  it('shows no promo and no banner on a first visit until the region is known', () => {
    h.geo.isLoading = true;
    renderPage();
    expect(screen.getByTestId('portfolio-banner-skeleton')).toBeTruthy();
    expect(banner()).toBeNull();
    expectNoPromo();
  });

  it('shows an unrestricted region no banner', () => {
    setSettled({ depositedUsd: 5000, idleUsd: 0 });
    renderPage();
    expect(banner()).toBeNull();
    expect(screen.queryByTestId('portfolio-banner-skeleton')).toBeNull();
  });
});

describe('ConnectedPortfolio decision cache', () => {
  it('first visit: optimistically shows the simulate callout while loading', () => {
    renderPage();
    expect(screen.getByTestId('savings-tvl-callout')).toBeTruthy();
    expect(screen.queryByTestId('allocate-stablecoins-banner')).toBeNull();
  });

  it('writes the settled decision to the cache', () => {
    setSettled({ depositedUsd: 5000, idleUsd: 0 });
    renderPage();
    expect(screen.queryByTestId('savings-tvl-callout')).toBeNull();
    expect(screen.queryByTestId('portfolio-statistics')).toBeNull();
    expect(readPortfolioDecision(ADDRESS_A)).toMatchObject({ outcome: 'none', tab: 'supplied' });
  });

  it('never persists a decision computed from a failed source', () => {
    // Errors settle as empty data — indistinguishable from an empty wallet,
    // so writing it would freeze a wrong outcome for the whole TTL.
    setSettled({ depositedUsd: 0, idleUsd: 0 });
    h.marketplace = {
      rows: [],
      maturedRows: [],
      isLoading: false,
      isPositionsLoading: false,
      isPositionsError: true
    };
    renderPage();
    expect(readPortfolioDecision(ADDRESS_A)).toBeNull();
  });

  it('renders a cached decision instantly, before anything loads', () => {
    writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' });
    renderPage();
    expect(screen.getByTestId('allocate-stablecoins-banner')).toBeTruthy();
    expect(screen.queryByTestId('savings-tvl-callout')).toBeNull();
    expect(screen.getByTestId('earnings-card').getAttribute('data-tab')).toBe('idle');
    // Statistics follow the frozen outcome too.
    expect(screen.getByTestId('portfolio-statistics')).toBeTruthy();
  });

  it('a cached allocate waits for the module config before painting the banner', () => {
    // The cached fast-path must not ride the optimistic default: a user
    // without the savings module would see the promo flash until the config
    // lands and pulls it.
    writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' });
    h.geo = { restricted: false, isLoading: true };
    renderPage();
    expect(screen.queryByTestId('allocate-stablecoins-banner')).toBeNull();
  });

  it('a cached allocate never paints the banner when savings is unavailable', () => {
    writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' });
    h.geo = { restricted: true, isLoading: false };
    renderPage();
    expect(screen.queryByTestId('allocate-stablecoins-banner')).toBeNull();
  });

  it('never swaps the view mid-visit: settling data only rewrites the cache', () => {
    writePortfolioDecision(ADDRESS_A, { outcome: 'simulate', tab: 'idle' });
    const { rerender } = renderPage();
    expect(screen.getByTestId('savings-tvl-callout')).toBeTruthy();

    // Queries settle on a portfolio that contradicts the hint ($5k supplied).
    setSettled({ depositedUsd: 5000, idleUsd: 0 });
    rerender(
      <I18nProvider i18n={i18n}>
        <ConnectedPortfolio key={h.address} />
      </I18nProvider>
    );

    expect(screen.getByTestId('savings-tvl-callout')).toBeTruthy();
    expect(screen.getByTestId('earnings-card').getAttribute('data-tab')).toBe('idle');
    const rewritten = readPortfolioDecision(ADDRESS_A);
    expect(rewritten).toMatchObject({ outcome: 'none', tab: 'supplied' });
    // The rewrite restarts the TTL clock too.
    expect(rewritten!.updatedAt).toBeGreaterThanOrEqual(Date.now() - 5000);
  });

  it('treats an expired cache entry as a first visit', () => {
    localStorage.setItem(
      `portfolioDecision:v1:${ADDRESS_A}`,
      JSON.stringify({
        outcome: 'allocate',
        tab: 'idle',
        updatedAt: Date.now() - PORTFOLIO_DECISION_TTL_MS - 1000
      })
    );
    renderPage();
    expect(screen.queryByTestId('allocate-stablecoins-banner')).toBeNull();
    expect(screen.getByTestId('savings-tvl-callout')).toBeTruthy();
  });

  it('geo restriction beats the cached outcome', () => {
    writePortfolioDecision(ADDRESS_A, { outcome: 'simulate', tab: 'idle' });
    h.geo = { restricted: true, isLoading: false };
    renderPage();
    expect(screen.queryByTestId('savings-tvl-callout')).toBeNull();
    expect(screen.queryByTestId('allocate-stablecoins-banner')).toBeNull();
  });

  it('renders a cached `none` instantly: no callouts, no statistics', () => {
    writePortfolioDecision(ADDRESS_A, { outcome: 'none', tab: 'supplied' });
    renderPage();
    expect(screen.queryByTestId('savings-tvl-callout')).toBeNull();
    expect(screen.queryByTestId('allocate-stablecoins-banner')).toBeNull();
    expect(screen.queryByTestId('portfolio-statistics')).toBeNull();
    expect(screen.getByTestId('earnings-card').getAttribute('data-tab')).toBe('supplied');
  });

  it('settling on idle stablecoins writes `allocate` and shows the banner', () => {
    setSettled({ depositedUsd: 0, idleUsd: 5000 });
    renderPage();
    expect(screen.getByTestId('allocate-stablecoins-banner')).toBeTruthy();
    expect(screen.queryByTestId('savings-tvl-callout')).toBeNull();
    expect(screen.getByTestId('portfolio-statistics')).toBeTruthy();
    expect(readPortfolioDecision(ADDRESS_A)).toMatchObject({ outcome: 'allocate', tab: 'idle' });
  });

  it('settling on an empty wallet writes `simulate` and keeps the callout', () => {
    setSettled({ depositedUsd: 0, idleUsd: 0 });
    renderPage();
    expect(screen.getByTestId('savings-tvl-callout')).toBeTruthy();
    expect(screen.getByTestId('portfolio-statistics')).toBeTruthy();
    expect(readPortfolioDecision(ADDRESS_A)).toMatchObject({ outcome: 'simulate', tab: 'idle' });
  });

  it('does not write the cache until every source has settled', () => {
    setSettled({ depositedUsd: 5000, idleUsd: 0 });
    h.balances = { balances: [], isLoading: true, isError: false };
    renderPage();
    expect(readPortfolioDecision(ADDRESS_A)).toBeNull();
  });

  it('a manual tab pick beats the cached default', () => {
    writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' });
    renderPage();
    expect(screen.getByTestId('earnings-card').getAttribute('data-tab')).toBe('idle');
    fireEvent.click(screen.getByTestId('pick-supplied-tab'));
    expect(screen.getByTestId('earnings-card').getAttribute('data-tab')).toBe('supplied');
  });

  it('holds a cached callout until the module config settles', () => {
    // Formerly the cached callout painted through the config load on the
    // optimistic default; that flashed the promo for users without the
    // savings module, so cached promos now wait for the settled config.
    writePortfolioDecision(ADDRESS_A, { outcome: 'simulate', tab: 'idle' });
    h.geo = { restricted: false, isLoading: true };
    renderPage();
    expect(screen.queryByTestId('savings-tvl-callout')).toBeNull();
  });

  it('chips the cached allocate banner while figures load, then fills it in', () => {
    writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' });
    const { rerender } = renderPage();
    expect(screen.getByTestId('allocate-stablecoins-banner').getAttribute('data-idle-usd')).toBe('loading');

    setSettled({ depositedUsd: 0, idleUsd: 5000 });
    rerender(
      <I18nProvider i18n={i18n}>
        <ConnectedPortfolio key={h.address} />
      </I18nProvider>
    );
    // Figures may land mid-view — only the outcome is frozen.
    expect(screen.getByTestId('allocate-stablecoins-banner').getAttribute('data-idle-usd')).toBe('5000');
  });

  it('an address switch remounts onto the next address cache', () => {
    writePortfolioDecision(ADDRESS_A, { outcome: 'allocate', tab: 'idle' });
    const { rerender } = renderPage();
    expect(screen.getByTestId('allocate-stablecoins-banner')).toBeTruthy();

    // PortfolioPage keys ConnectedPortfolio by address — simulate the switch.
    h.address = ADDRESS_B;
    setSettled({ depositedUsd: 5000, idleUsd: 0 });
    rerender(
      <I18nProvider i18n={i18n}>
        <ConnectedPortfolio key={h.address} />
      </I18nProvider>
    );

    expect(screen.queryByTestId('allocate-stablecoins-banner')).toBeNull();
    expect(screen.queryByTestId('savings-tvl-callout')).toBeNull();
    expect(readPortfolioDecision(ADDRESS_B)).toMatchObject({ outcome: 'none', tab: 'supplied' });
  });
});
