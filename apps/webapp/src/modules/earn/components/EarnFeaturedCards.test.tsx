import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Intent } from '@/lib/enums';
import type { EarnProductRow } from '@/hooks';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EarnFeaturedCards, HIGHLIGHTED_PRODUCTS } from './EarnFeaturedCards';

// Pin the JS breakpoint per test (happy-dom's 1024 viewport = desktop).
const breakpoint = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/hooks/ui/useBreakpoint', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks/ui/useBreakpoint')>();
  return {
    ...actual,
    useBreakpointIndex: () => ({ bpi: breakpoint.isMobile ? actual.BP.sm : actual.BP.desktop })
  };
});

vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));

i18n.load('en', {});
i18n.activate('en');

const savingsRow: EarnProductRow = {
  id: 'savings',
  kind: 'savings',
  intent: Intent.SAVINGS_INTENT,
  name: 'Sky Savings Rate',
  tokenSymbol: 'sUSDS',
  supplyTokens: ['USDS', 'DAI', 'USDC'],
  risk: 'low',
  riskProfile: 'savings',
  networks: [1],
  detailPath: '/earn/savings',
  rate: { value: 0.0375, formatted: '3.75%' },
  rate30d: { value: 0.036, formatted: '3.60%' },
  isLoading: false,
  error: null
};

// 2026-06-18T00:00:00Z
const fixedRow: EarnProductRow = {
  id: 'fixed-0xabc',
  kind: 'fixed',
  intent: Intent.FIXED_INTENT,
  name: 'Pendle sUSDS',
  tokenSymbol: 'sUSDS',
  supplyTokens: ['USDS', 'USDC', 'sUSDS'],
  risk: 'moderate',
  riskProfile: 'fixed',
  networks: [1],
  detailPath: '/earn/fixed/susds',
  maturity: 1781740800,
  rate: { value: 0.05, formatted: '5.00%' },
  rate30d: { value: 0.048, formatted: '4.80%' },
  isLoading: false,
  error: null
};

/** The shipped descriptor list with per-product `visible` overridden. */
const withVisibility = (visibility: Record<string, boolean>) =>
  HIGHLIGHTED_PRODUCTS.map(product => ({
    ...product,
    visible: visibility[product.id] ?? product.visible
  }));

const renderCards = (
  rows: EarnProductRow[] = [savingsRow, fixedRow],
  onSelect = vi.fn(),
  products?: typeof HIGHLIGHTED_PRODUCTS,
  isSupplyRestricted: (row: EarnProductRow) => boolean = () => false
) => {
  render(
    <I18nProvider i18n={i18n}>
      <TooltipProvider>
        <EarnFeaturedCards
          rows={rows}
          onSelect={onSelect}
          products={products}
          isSupplyRestricted={isSupplyRestricted}
        />
      </TooltipProvider>
    </I18nProvider>
  );
  return onSelect;
};

describe('EarnFeaturedCards — mobile featured products (M6.2, comp 486:22051)', () => {
  beforeEach(() => {
    breakpoint.isMobile = true;
  });
  afterEach(() => {
    breakpoint.isMobile = false;
    cleanup();
  });

  it('renders the single highlighted Sky Savings card with the live rate and a working Supply CTA', () => {
    const onSelect = renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ fixed: false }));

    expect(screen.getByText('Sky Savings')).toBeTruthy();
    expect(screen.getByText('3.75%')).toBeTruthy();

    // Both the desktop and phone-tier CTAs read "Supply" (APP-557); jsdom
    // applies no breakpoint classes, so the vertical card renders both.
    fireEvent.click(screen.getAllByRole('button', { name: 'Supply' })[0]);
    expect(onSelect).toHaveBeenCalledWith('savings');
  });

  it('hides products whose descriptor is not visible (1036:201301)', () => {
    renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ fixed: false }));

    expect(screen.queryByText('Pendle sUSDS')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Supply' })).toHaveLength(2);
  });

  it('renders the Pendle fixed-yield card with maturity stat when its descriptor is visible', () => {
    const onSelect = renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ fixed: true }));

    expect(screen.getByText('Pendle sUSDS')).toBeTruthy();
    expect(screen.getByText('Maturity date')).toBeTruthy();
    expect(screen.getByText('18 Jun 2026')).toBeTruthy();
    expect(screen.getByText('5.00%')).toBeTruthy();

    fireEvent.click(
      within(screen.getByTestId('earn-featured-fixed')).getAllByRole('button', { name: 'Supply' })[0]
    );
    expect(onSelect).toHaveBeenCalledWith('fixed-0xabc');
  });

  it('shows a boosted fixed-yield rate as a net Rate with its breakdown (APP-717)', () => {
    const boostedRow: EarnProductRow = {
      ...fixedRow,
      rate: { value: 0.065, formatted: '6.50%' },
      rateBreakdown: { netRate: 0.065, fixedApy: 0.05, boostApr: 0.015, rewardSymbol: 'USDS' }
    };
    renderCards([savingsRow, boostedRow], vi.fn(), withVisibility({ savings: false, fixed: true }));

    const card = within(screen.getByTestId('earn-featured-fixed'));
    // The stat is the net rate, hoverable for the split...
    expect(card.getByTestId('fixed-yield-rate-breakdown').textContent).toBe('6.50%');
    // ...under "Rate" even on mobile: the net figure adds an APR to an APY.
    expect(card.getByText('Rate')).toBeTruthy();
    expect(card.queryByText('APY')).toBeNull();
  });

  it('keeps the mobile APY label on an unboosted fixed-yield rate', () => {
    renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ savings: false, fixed: true }));

    const card = within(screen.getByTestId('earn-featured-fixed'));
    expect(card.getByText('APY')).toBeTruthy();
    expect(card.queryByTestId('fixed-yield-rate-breakdown')).toBeNull();
  });

  it('can highlight the fixed-yield product alone', () => {
    renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ savings: false, fixed: true }));

    expect(screen.queryByText('Sky Savings')).toBeNull();
    expect(screen.getByText('Pendle sUSDS')).toBeTruthy();
  });

  it('skips a visible product whose marketplace row is absent', () => {
    renderCards([savingsRow], vi.fn(), withVisibility({ fixed: true }));

    expect(screen.getByText('Sky Savings')).toBeTruthy();
    expect(screen.queryByText('Pendle sUSDS')).toBeNull();
  });

  it('renders nothing when no visible product has a row', () => {
    renderCards([fixedRow], vi.fn(), withVisibility({ fixed: false }));

    expect(screen.queryByTestId('earn-featured-cards')).toBeNull();
  });
});

describe('EarnFeaturedCards — desktop (APP-395)', () => {
  afterEach(cleanup);

  it('renders the full-width horizontal savings card with a Supply CTA when it is the only visible card (1036:201301)', () => {
    const onSelect = renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ fixed: false }));

    expect(screen.getByTestId('earn-featured-savings-wide')).toBeTruthy();
    // The rate renders inside the "Supply … at {rate} APY" headline.
    expect(screen.getByText('3.75%')).toBeTruthy();
    expect(screen.getByText('TVL')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Supply' }));
    expect(onSelect).toHaveBeenCalledWith('savings');
  });

  it('renders two vertical cards with Supply CTAs when both products are visible (1036:201228)', () => {
    const onSelect = renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ fixed: true }));

    expect(screen.queryByTestId('earn-featured-savings-wide')).toBeNull();
    expect(screen.getByTestId('earn-featured-savings')).toBeTruthy();
    expect(screen.getByTestId('earn-featured-fixed')).toBeTruthy();

    // Each vertical card carries a desktop and a phone-tier Supply button.
    expect(screen.getAllByRole('button', { name: 'Supply' })).toHaveLength(4);
    fireEvent.click(
      within(screen.getByTestId('earn-featured-fixed')).getAllByRole('button', { name: 'Supply' })[0]
    );
    expect(onSelect).toHaveBeenCalledWith('fixed-0xabc');
  });

  it('exposes the risk stat as an interactive details trigger on every card treatment (APP-396)', () => {
    renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ fixed: true }));
    // Two vertical cards → one trigger each.
    expect(screen.getAllByRole('button', { name: 'Risk profile' })).toHaveLength(2);
    cleanup();

    renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ fixed: false }));
    // Wide savings card → its Risk stat is the trigger.
    expect(screen.getByTestId('earn-featured-savings-wide')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Risk profile' })).toBeTruthy();
  });

  it('falls back to the vertical card when the only visible product has no wide treatment', () => {
    renderCards([savingsRow, fixedRow], vi.fn(), withVisibility({ savings: false, fixed: true }));

    expect(screen.queryByTestId('earn-featured-savings-wide')).toBeNull();
    expect(screen.getByTestId('earn-featured-fixed')).toBeTruthy();
  });
});

describe('EarnFeaturedCards — supply-restricted products (APP-736)', () => {
  afterEach(cleanup);

  it('says View on a restricted card, which still opens the product', () => {
    const onSelect = renderCards([savingsRow, fixedRow], vi.fn(), undefined, row => row.kind === 'savings');

    const savings = within(screen.getByTestId('earn-featured-savings'));
    expect(savings.queryByRole('button', { name: 'Supply' })).toBeNull();
    fireEvent.click(savings.getAllByRole('button', { name: 'View' })[0]);
    expect(onSelect).toHaveBeenCalledWith('savings');

    // The restriction is per product.
    const fixed = within(screen.getByTestId('earn-featured-fixed'));
    expect(fixed.queryByRole('button', { name: 'View' })).toBeNull();
    expect(fixed.getAllByRole('button', { name: 'Supply' })).toHaveLength(2);
  });

  it('says View on the wide card too', () => {
    renderCards([savingsRow], vi.fn(), undefined, () => true);

    expect(screen.getByTestId('earn-featured-savings-wide')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Supply' })).toBeNull();
  });
});
