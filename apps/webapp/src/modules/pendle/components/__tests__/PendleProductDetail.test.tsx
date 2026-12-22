import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendleBoostConfig, PendleMarketConfig } from '@/hooks/pendle/pendle';
import { TooltipProvider } from '@/components/ui/tooltip';

i18n.load('en', {});
i18n.activate('en');

const MARKET: PendleMarketConfig = {
  name: 'PT-USDG',
  slug: 'pt-usdg',
  ptSymbol: 'PT-USDG-28MAY2026',
  marketAddress: '0xc5b32dba5f29f8395fb9591e1a15f23a75214f33',
  ptToken: '0x9db38D74a0D29380899aD354121DfB521aDb0548',
  ytToken: '0x4a1294749A70bc32A998B49dd11Bf26E9379e3C1',
  syToken: '0xc1799CaB1F201946f7CFaFBaF1BCC089b2F08927',
  underlyingToken: '0xe343167631d89B6Ffc58B88d6b7fB0228795491D',
  underlyingSymbol: 'USDG',
  underlyingDecimals: 6,
  expiry: 1795651200 // 26 Nov 2026
};

// Mutable API stats — tests drive loading/loaded branches.
const h = vi.hoisted(() => ({
  access: 'full' as import('@/modules/geo-config/hooks/useProductAccess').ProductAccess,
  // What the page reported to the access hook.
  hasPosition: undefined as boolean | undefined,
  ptBalances: undefined as Record<string, bigint> | undefined,
  unreadMarkets: [] as string[],
  stats: undefined as
    | Record<
        string,
        {
          impliedApy: number;
          underlyingApy?: number;
          tvl?: number;
          liquidity?: number;
          expirySec?: number;
          boost?: PendleBoostConfig;
        }
      >
    | undefined
}));

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return { ...actual, useChains: () => [{ id: 1 }], useChainId: () => 1 };
});

vi.mock('@/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks')>();
  return {
    ...actual,
    usePendleMarketsApiData: () => ({
      data: h.stats,
      isLoading: false,
      error: undefined,
      mutate: () => undefined,
      dataSources: []
    }),
    usePendleUserPtBalances: () => ({ data: h.ptBalances, unreadMarkets: h.unreadMarkets }),
    productNetworks: () => [1]
  };
});

vi.mock('@/modules/geo-config/hooks/usePositionAccess', () => ({
  usePositionAccess: (_module: string, hasPosition: boolean | undefined) => {
    h.hasPosition = hasPosition;
    return h.access;
  }
}));

// TanStack Router <Link> needs a router context — swap AppLink for a plain anchor.
vi.mock('@/lib/navigation', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/navigation')>();
  return { ...actual, AppLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a> };
});

// Leaf slots are stubbed — slot wiring is the unit under test, not their internals.
vi.mock('../PendleDetailChart', () => ({
  PendleDetailChart: () => <div data-testid="mock-chart" />
}));
vi.mock('../PendlePositionCard', () => ({
  PendlePositionCard: ({ market, access }: { market: { slug: string }; access: string }) => (
    <div data-testid="mock-position" data-market-slug={market.slug} data-access={access} />
  )
}));
vi.mock('../PendleTransactionsTable', () => ({
  PendleTransactionsTable: () => <div data-testid="mock-tx-table" />
}));
vi.mock('@/modules/ui/components/NetworkSelect', () => ({
  NetworkSelect: () => <div />,
  useNetworkTitleBadge: () => null
}));
vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));

import { PendleProductDetail } from '../PendleProductDetail';

const renderDetail = (market: PendleMarketConfig = MARKET) =>
  render(
    <I18nProvider i18n={i18n}>
      <TooltipProvider>
        <PendleProductDetail market={market} />
      </TooltipProvider>
    </I18nProvider>
  );

// Before MARKET's 26 Nov 2026 expiry, so the live-market specs keep passing after that date.
const BEFORE_EXPIRY_MS = Date.UTC(2026, 9, 1);

describe('PendleProductDetail', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE_EXPIRY_MS);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    h.stats = undefined;
  });

  it('renders the market name as the page title with its maturity date', () => {
    renderDetail();

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toContain('PT-USDG');
    // Maturity subtitle in the header (26 Nov 2026) — under the title, not
    // inside the heading, so the h1's accessible name stays the market name.
    expect(heading.textContent).not.toMatch(/2026/);
    expect(heading.parentElement?.parentElement?.textContent).toMatch(/2026/);
  });

  it('surfaces the market stats in the Details grid', () => {
    h.stats = {
      [MARKET.marketAddress]: {
        impliedApy: 0.0486,
        underlyingApy: 0.0365,
        tvl: 1_650_000_000,
        liquidity: 1_947_757
      }
    };
    renderDetail();

    const details = screen.getByTestId('product-detail-details');
    expect(details.textContent).toContain('4.86%'); // Fixed APY
    expect(details.textContent).toContain('3.65%'); // Underlying APY
    expect(details.textContent).toContain('$1,650,000,000'); // TVL, full figure like the vault detail
    expect(details.textContent).toContain('$1,947,757'); // AMM liquidity
    expect(details.textContent).toMatch(/2026/); // Maturity date
    expect(screen.getByRole('img', { name: 'moderate' })).toBeTruthy(); // Risk meter
  });

  describe('while a boost campaign runs (APP-717)', () => {
    const DAY_MS = 86_400_000;
    const boost = {
      apr: 0.015,
      rewardSymbol: 'USDS',
      startsAt: (BEFORE_EXPIRY_MS - DAY_MS) / 1000,
      endsAt: (BEFORE_EXPIRY_MS + DAY_MS) / 1000
    };

    it('shows the net rate under a Rate label, with the breakdown trigger', () => {
      h.stats = { [MARKET.marketAddress]: { impliedApy: 0.0486, boost } };
      renderDetail();

      const details = screen.getByTestId('product-detail-details');
      expect(details.textContent).toContain('Rate6.36%'); // 4.86% fixed + 1.50% boost
      expect(details.textContent).not.toContain('Fixed APY');
      expect(screen.getByTestId('fixed-yield-rate-breakdown')).toBeTruthy();
    });

    it('drops back to the Fixed APY row once the campaign ends', () => {
      vi.setSystemTime(BEFORE_EXPIRY_MS + DAY_MS);
      h.stats = { [MARKET.marketAddress]: { impliedApy: 0.0486, boost } };
      renderDetail();

      const details = screen.getByTestId('product-detail-details');
      expect(details.textContent).toContain('Fixed APY4.86%');
      expect(screen.queryByTestId('fixed-yield-rate-breakdown')).toBeNull();
    });
  });

  it('renders placeholders when the markets API has not loaded', () => {
    renderDetail();

    const details = screen.getByTestId('product-detail-details');
    expect(details.textContent).toContain('–');
  });

  it('renders the maturity progress section', () => {
    renderDetail();

    const section = screen.getByTestId('product-detail-after-details');
    expect(section.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(section.textContent).toMatch(/2026/); // maturity date label
  });

  it('says "(1 day)" rather than "(1 days)" in the Maturity row on the last full day', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    h.stats = { [MARKET.marketAddress]: { impliedApy: 0.0486, expirySec: nowSec + 1.5 * 86_400 } };
    renderDetail();

    const details = screen.getByTestId('product-detail-details');
    expect(details.textContent).toContain('(1 day)');
    expect(details.textContent).not.toContain('1 days');
  });

  it('says "less than a day" rather than "(0 days)" inside the last day', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    h.stats = { [MARKET.marketAddress]: { impliedApy: 0.0486, expirySec: nowSec + 0.5 * 86_400 } };
    renderDetail();

    const details = screen.getByTestId('product-detail-details');
    expect(details.textContent).toContain('(less than a day)');
    expect(details.textContent).not.toContain('0 days');
    expect(details.textContent).not.toContain('Matured');
  });

  it('says "(Matured)" once the market has expired', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    h.stats = { [MARKET.marketAddress]: { impliedApy: 0.0486, expirySec: nowSec - 86_400 } };
    renderDetail();

    expect(screen.getByTestId('product-detail-details').textContent).toContain('(Matured)');
  });

  it('renders the About intro with a worked example from the live rate', () => {
    h.stats = { [MARKET.marketAddress]: { impliedApy: 0.0486 } };
    renderDetail();

    const about = screen.getByTestId('product-detail-about');
    expect(about.textContent).toContain('Fix a rate on your USDG until maturity');
    // Worked example: 100 USDG compounded at 4.86% over the remaining term.
    expect(about.textContent).toMatch(
      /e\.g\. supply 100 USDG today and claim [\d.]+ USDG in \d+ days \(4\.86%/
    );
    expect(screen.getByRole('link', { name: 'Pendle site' }).getAttribute('href')).toBe(
      'https://pendle.finance/'
    );
    expect(screen.getByRole('link', { name: 'User Risks' }).getAttribute('href')).toBe(
      'https://docs.sky.money/user-risks'
    );
    expect(screen.getByRole('button', { name: 'Eligibility' })).toBeTruthy();
    expect(about.textContent).not.toContain('Learn more in the User Risk Documentation');
  });

  it('says "one day" rather than "1 days" on the last full day', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    h.stats = { [MARKET.marketAddress]: { impliedApy: 0.0486, expirySec: nowSec + 1.5 * 86_400 } };
    renderDetail();

    const about = screen.getByTestId('product-detail-about');
    expect(about.textContent).toMatch(
      /e\.g\. supply 100 USDG today and claim [\d.]+ USDG in one day \(4\.86%/
    );
    expect(about.textContent).not.toContain('1 days');
  });

  it('drops the worked example inside the last day, where it would claim no yield', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    h.stats = { [MARKET.marketAddress]: { impliedApy: 0.0486, expirySec: nowSec + 0.5 * 86_400 } };
    renderDetail();

    const about = screen.getByTestId('product-detail-about');
    expect(about.textContent).toContain('Fix a rate on your USDG until maturity');
    expect(about.textContent).not.toContain('e.g. supply 100 USDG');
    expect(about.textContent).not.toContain('0 days');
  });

  it('omits the worked example until the markets API loads', () => {
    renderDetail();

    const about = screen.getByTestId('product-detail-about');
    expect(about.textContent).toContain('Fix a rate on your USDG until maturity');
    expect(about.textContent).not.toContain('Supply 100');
  });

  it('renders the three About accordion rows with their copy collapsed', () => {
    renderDetail();

    const faq = screen.getByTestId('pendle-detail-faq');
    expect(faq.textContent).toContain('Fixed vs. variable');
    expect(faq.textContent).toContain('Withdrawing');
    expect(faq.textContent).toContain('APY');
    // Bodies are collapsed by default.
    expect(faq.textContent).not.toContain('variable yield that moves with the market');
  });

  it('mounts the chart, position and transactions slots', () => {
    renderDetail();

    expect(screen.getByTestId('mock-chart')).toBeTruthy();
    expect(screen.getByTestId('mock-position').getAttribute('data-market-slug')).toBe('pt-usdg');
    expect(screen.getByTestId('mock-tx-table')).toBeTruthy();
  });

  describe('matured market', () => {
    beforeEach(() => {
      vi.setSystemTime((MARKET.expiry + 86_400) * 1000);
      h.stats = {
        [MARKET.marketAddress]: { impliedApy: 0, underlyingApy: 0.045, tvl: 12_345, liquidity: 678 }
      };
    });

    it('keeps the rate, risk and maturity rows, with the fixed rate ended', () => {
      renderDetail();

      const details = screen.getByTestId('product-detail-details');
      expect(details.textContent).toContain('Risk profile');
      expect(details.textContent).toContain('(Matured)');
      expect(details.textContent).toContain('Fixed APYEnded');
      expect(details.textContent).toContain('Underlying APY');
      expect(details.textContent).not.toContain('TVL');
      expect(details.textContent).not.toContain('AMM liquidity');
    });

    it('dates the page title, so it reads apart from the live market', () => {
      renderDetail();

      expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(`${MARKET.name} · `);
    });

    it('keeps the rate chart', () => {
      renderDetail();

      expect(screen.getByTestId('mock-chart')).toBeTruthy();
    });
  });
});

describe('PendleProductDetail region restriction', () => {
  afterEach(() => {
    cleanup();
    h.access = 'full';
    h.ptBalances = undefined;
    h.unreadMarkets = [];
  });

  it.each([
    ['withdraw-only', 'Withdraw only'],
    ['view-only', 'View only']
  ] as const)('badges the title and tells the card when %s', (access, label) => {
    h.access = access;
    renderDetail();

    expect(screen.getByTestId(`${access}-badge`).textContent).toBe(label);
    expect(screen.getByTestId('mock-position').dataset.access).toBe(access);
  });

  it.each(['full', 'loading', 'connect-wallet'] as const)('shows no badge when %s', access => {
    h.access = access;
    renderDetail();

    expect(screen.queryByTestId('withdraw-only-badge')).toBeNull();
    expect(screen.queryByTestId('view-only-badge')).toBeNull();
  });

  // An unread balance must not pass for an empty one.
  it.each([
    [undefined, undefined],
    [{ [MARKET.marketAddress]: 1n }, true],
    [{ [MARKET.marketAddress]: 0n }, false]
  ])('reports the read position (%s)', (balances, expected) => {
    h.ptBalances = balances;
    renderDetail();
    expect(h.hasPosition).toBe(expected);
  });

  it('does not report a failed balance as no position', () => {
    h.ptBalances = { [MARKET.marketAddress]: 0n };
    h.unreadMarkets = [MARKET.marketAddress];
    renderDetail();
    expect(h.hasPosition).toBeUndefined();
  });
});
