import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IdleSupplyInfo, IdleToken } from '../helpers/idleView';
import type { SupplyAccess } from '../hooks/useSupplyAccess';

// Pin the JS breakpoint per test (happy-dom's 1024 viewport = table mode).
const breakpoint = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/hooks/ui/useBreakpoint', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks/ui/useBreakpoint')>();
  return {
    ...actual,
    useBreakpointIndex: () => ({ bpi: breakpoint.isMobile ? actual.BP.sm : actual.BP.desktop })
  };
});

const region = vi.hoisted(() => ({ isVerified: true }));
vi.mock('@/modules/geo-config/hooks/useGeoConfig', () => ({
  useGeoConfig: () => ({ config: { countryCode: 'US' }, isRegionVerified: region.isVerified })
}));

vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));

import { IdleStablecoinsTable } from './IdleStablecoinsTable';

i18n.load('en', {});
i18n.activate('en');

const TOKENS: IdleToken[] = [
  {
    symbol: 'USDS',
    name: 'USDS Stablecoin',
    amount: 1000,
    amountUsd: 1000,
    color: '#888',
    hoverColor: '#888',
    share: 0.95
  },
  {
    symbol: 'USDC',
    name: 'USD Coin',
    amount: 50,
    amountUsd: 50,
    color: '#999',
    hoverColor: '#999',
    share: 0.05
  }
];

const SUPPLY_INFO = new Map<string, IdleSupplyInfo>([
  ['USDS', { bestRate: 0.0475, venueCount: 3 }],
  ['USDC', { bestRate: 0.04, venueCount: 1 }]
]);

// A holder unless said otherwise; `undefined` (unknown) has to be passed as such.
const renderIdle = (
  onSupply = vi.fn(),
  supplyAccess: SupplyAccess = 'open',
  ...position: [hasEarnPosition: boolean | undefined] | []
) => {
  const hasEarnPosition = position.length > 0 ? position[0] : true;
  render(
    <I18nProvider i18n={i18n}>
      <IdleStablecoinsTable
        tokens={TOKENS}
        supplyInfo={SUPPLY_INFO}
        supplyAccess={supplyAccess}
        hasEarnPosition={hasEarnPosition}
        onSupply={onSupply}
      />
    </I18nProvider>
  );
  return onSupply;
};

describe('IdleStablecoinsTable — desktop table', () => {
  afterEach(cleanup);

  it('renders the table with a row per token', () => {
    renderIdle();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getAllByTestId('idle-row')).toHaveLength(2);
  });
});

describe('IdleStablecoinsTable — mobile cards (M5)', () => {
  beforeEach(() => {
    breakpoint.isMobile = true;
  });
  afterEach(() => {
    breakpoint.isMobile = false;
    cleanup();
  });

  it('renders a card per token with the balance and a Supply CTA', () => {
    renderIdle();

    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByTestId('idle-row')).toHaveLength(2);
    expect(screen.getByText('USDS Stablecoin')).toBeTruthy();
    expect(screen.getAllByText('Balance')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Supply' })).toHaveLength(2);
  });

  it('routes the card Supply CTA through onSupply with the token symbol', () => {
    const onSupply = renderIdle();

    fireEvent.click(screen.getAllByRole('button', { name: 'Supply' })[1]);
    expect(onSupply).toHaveBeenCalledWith('USDC');
  });
});

describe('IdleStablecoinsTable — restricted region', () => {
  afterEach(() => {
    region.isVerified = true;
    breakpoint.isMobile = false;
    cleanup();
  });

  it.each([false, true])('disables Supply and drops the rate badges (mobile: %s)', isMobile => {
    breakpoint.isMobile = isMobile;
    const onSupply = renderIdle(vi.fn(), 'restricted');

    const buttons = screen.getAllByRole('button', { name: 'Supply' });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(button);
    }
    expect(onSupply).not.toHaveBeenCalled();
    expect(screen.queryByText(/4\.75%/)).toBeNull();
    expect(screen.queryByText('1:1 USDC')).toBeNull();
  });

  it('reaches the disabled Supply by keyboard, and focus opens its tooltip', async () => {
    renderIdle(vi.fn(), 'restricted');
    const button = screen.getAllByTestId('idle-supply-disabled')[0] as HTMLButtonElement;

    // The native attribute would take the button out of the tab order.
    expect(button.disabled).toBe(false);
    expect(button.tabIndex).toBe(0);
    fireEvent.focus(button);

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toContain('Limited access in your jurisdiction');
    expect(tooltip.textContent).toContain(
      "Supplying isn't available in your jurisdiction (identified as US). You can still withdraw your assets."
    );
  });

  it('says the region could not be verified, claiming nothing about it', async () => {
    region.isVerified = false;
    renderIdle(vi.fn(), 'restricted');
    fireEvent.focus(screen.getAllByTestId('idle-supply-disabled')[0]);

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toContain('Limited access');
    expect(tooltip.textContent).toContain(
      "We couldn't verify your region, so Earn products are unavailable. You can still withdraw your assets."
    );
    expect(tooltip.textContent).not.toContain('jurisdiction');
  });

  // Nothing supplied (or not known yet): there is nothing to withdraw.
  it.each([
    [false, true, "Supplying isn't available in your jurisdiction (identified as US)."],
    [undefined, true, "Supplying isn't available in your jurisdiction (identified as US)."],
    [false, false, "We couldn't verify your region, so Earn products are unavailable."],
    [undefined, false, "We couldn't verify your region, so Earn products are unavailable."]
  ])(
    'promises no withdrawal without an Earn position (position: %s, region verified: %s)',
    async (hasEarnPosition, isVerified, copy) => {
      region.isVerified = isVerified;
      renderIdle(vi.fn(), 'restricted', hasEarnPosition);
      fireEvent.focus(screen.getAllByTestId('idle-supply-disabled')[0]);

      const tooltip = await screen.findByRole('tooltip');
      expect(tooltip.textContent).toContain(copy);
      expect(tooltip.textContent).not.toContain('withdraw');
    }
  );

  it('claims neither state while the region loads', () => {
    renderIdle(vi.fn(), 'loading');
    expect(screen.queryByRole('button', { name: 'Supply' })).toBeNull();
  });
});
