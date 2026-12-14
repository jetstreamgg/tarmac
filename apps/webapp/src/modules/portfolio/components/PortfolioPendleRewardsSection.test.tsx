import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PendleClaimableReward } from '@/hooks';

const h = vi.hoisted(() => ({
  rewards: undefined as Record<string, PendleClaimableReward[]> | undefined,
  prices: undefined as Record<string, { price: string }> | undefined
}));

vi.mock('@/hooks', async importOriginal => ({
  ...(await importOriginal<typeof import('@/hooks')>()),
  usePendleClaimableRewards: () => ({ data: h.rewards }),
  usePrices: () => ({ data: h.prices })
}));
vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));

import { PortfolioPendleRewardsSection } from './PortfolioPendleRewardsSection';

i18n.load('en', {});
i18n.activate('en');

const renderSection = () =>
  render(
    <I18nProvider i18n={i18n}>
      <PortfolioPendleRewardsSection />
    </I18nProvider>
  );

const usds = (amount: number): PendleClaimableReward => ({
  tokenSymbol: 'USDS',
  amount,
  formattedAmount: amount.toFixed(2)
});

describe('PortfolioPendleRewardsSection (APP-717)', () => {
  afterEach(() => {
    h.rewards = undefined;
    h.prices = undefined;
    cleanup();
  });

  it('renders nothing until the rewards read resolves', () => {
    renderSection();
    expect(screen.queryByTestId('portfolio-pendle-rewards')).toBeNull();
  });

  it('renders nothing when the wallet has nothing to claim', () => {
    h.rewards = { '0xmarket': [] };
    renderSection();
    expect(screen.queryByTestId('portfolio-pendle-rewards')).toBeNull();
  });

  it('lists a claimable reward with a link out to Pendle and no in-app claim', () => {
    h.rewards = { '0xmarket': [usds(12.34)] };
    h.prices = { USDS: { price: '0.9997' } };
    renderSection();

    const section = within(screen.getByTestId('portfolio-pendle-rewards'));
    expect(section.getByText('Pendle Rewards')).toBeTruthy();
    expect(section.getAllByTestId('reward-row')).toHaveLength(1);
    expect(section.getByText('Sky USD')).toBeTruthy();
    expect(section.getByText('12.34')).toBeTruthy();
    // Valued through the app's price feed: 12.34 × 0.9997.
    expect(section.getByText('$12.34')).toBeTruthy();

    const link = section.getByTestId('portfolio-pendle-rewards-claim');
    expect(link.getAttribute('href')).toBe('https://app.pendle.finance/trade/dashboard');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(section.queryByTestId('reward-claim-button')).toBeNull();
    expect(section.queryByText('Claim all')).toBeNull();
  });

  it('adds one token up across markets into a single row', () => {
    h.rewards = { '0xmarketa': [usds(10)], '0xmarketb': [usds(2.5)] };
    renderSection();

    const section = within(screen.getByTestId('portfolio-pendle-rewards'));
    expect(section.getAllByTestId('reward-row')).toHaveLength(1);
    expect(section.getByText('12.50')).toBeTruthy();
  });

  it('lists the largest reward first, whatever order the markets come in', () => {
    h.rewards = {
      '0xmarketa': [{ tokenSymbol: 'SKY', amount: 0.5, formattedAmount: '0.50' }],
      '0xmarketb': [usds(1000)]
    };
    renderSection();

    const rows = within(screen.getByTestId('portfolio-pendle-rewards')).getAllByTestId('reward-row');
    expect(rows.map(row => within(row).getByText(/^(USDS|SKY)$/).textContent)).toEqual(['USDS', 'SKY']);
  });

  it('leaves the dollar line off a token the price feed does not cover', () => {
    h.rewards = { '0xmarket': [{ tokenSymbol: 'SKY', amount: 40, formattedAmount: '40.00' }] };
    h.prices = { USDS: { price: '0.9997' } };
    renderSection();

    const section = within(screen.getByTestId('portfolio-pendle-rewards'));
    expect(section.getByText('40.00')).toBeTruthy();
    expect(section.queryByText(/\$/)).toBeNull();
  });
});
