import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PendleClaimableReward } from '@/hooks';
import type { ClaimableReward } from '@/modules/claim';

const USDS = '0xdc035d45d973e3ec169d2276ddab16f1e407384f';
const SKY = '0x56072c95faa701256059aa122697b133aded9279';

const h = vi.hoisted(() => ({
  // What Pendle's rewards list shows per market: the fallback rows.
  listed: undefined as Record<string, PendleClaimableReward[]> | undefined,
  prices: undefined as Record<string, { price: string }> | undefined,
  status: 'unavailable' as 'loading' | 'ready' | 'unavailable',
  // What the claim adapter offers when the status is 'ready'.
  claims: [] as ClaimableReward[],
  openClaim: vi.fn(),
  markClaimed: vi.fn(),
  onSuccess: undefined as (() => void) | undefined
}));

vi.mock('@/hooks', async importOriginal => ({
  ...(await importOriginal<typeof import('@/hooks')>()),
  usePendleClaimableRewards: () => ({ data: h.listed }),
  usePrices: () => ({ data: h.prices })
}));
vi.mock('@/modules/claim', () => ({
  usePendleClaimStatus: () => h.status,
  pendleAdapter: { useClaimable: () => ({ rewards: h.claims, isLoading: false, refresh: () => undefined }) },
  useMarkPendleRewardsClaimed: () => h.markClaimed,
  useClaimRewardsModal: ({ onSuccess }: { onSuccess?: () => void }) => {
    h.onSuccess = onSuccess;
    return { openClaim: h.openClaim };
  }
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

const listed = (tokenSymbol: string, tokenAddress: string, amount: number): PendleClaimableReward => ({
  tokenSymbol,
  tokenAddress: tokenAddress as `0x${string}`,
  tokenDecimals: 18,
  amount,
  formattedAmount: amount.toFixed(2)
});

const claim = (tokenSymbol: string, tokenAddress: string, amount: number): ClaimableReward => ({
  id: `pendle:${tokenAddress}`,
  source: 'pendle',
  tokenSymbol,
  tokenName: tokenSymbol === 'USDS' ? 'Sky USD' : 'Sky token',
  icon: null,
  formattedAmount: amount.toFixed(2),
  amount,
  tokenAddress: tokenAddress as `0x${string}`,
  amountUsd: amount,
  chainId: 1
});

describe('PortfolioPendleRewardsSection (APP-717)', () => {
  afterEach(() => {
    h.listed = undefined;
    h.prices = undefined;
    h.status = 'unavailable';
    h.claims = [];
    h.openClaim.mockClear();
    h.markClaimed.mockClear();
    cleanup();
  });

  it('renders nothing while the claim is still being prepared', () => {
    h.status = 'loading';
    h.listed = { '0xmarket': [listed('USDS', USDS, 12.34)] };
    renderSection();
    expect(screen.queryByTestId('portfolio-pendle-rewards')).toBeNull();
  });

  describe('when the claim can be made in the app', () => {
    it('lists what the claim pays and opens the claim modal for the row token', () => {
      h.status = 'ready';
      h.claims = [claim('USDS', USDS, 15)];
      renderSection();

      const section = within(screen.getByTestId('portfolio-pendle-rewards'));
      expect(section.getByText('Pendle Rewards')).toBeTruthy();
      expect(section.getByText('15.00')).toBeTruthy();
      expect(section.getByText('$15.00')).toBeTruthy();
      // One row: its Claim is the only action, and there is no link out.
      expect(section.queryByText('Claim all')).toBeNull();
      expect(section.queryByText('Claim on Pendle')).toBeNull();

      fireEvent.click(section.getByTestId('reward-claim-button'));
      expect(h.openClaim).toHaveBeenCalledWith({ kind: 'pendle-token', tokenAddress: USDS });
    });

    it('offers Claim all over several tokens, in one Pendle-wide claim', () => {
      h.status = 'ready';
      h.claims = [claim('USDS', USDS, 15), claim('SKY', SKY, 40)];
      renderSection();

      const section = within(screen.getByTestId('portfolio-pendle-rewards'));
      expect(section.getAllByTestId('reward-row')).toHaveLength(2);
      fireEvent.click(section.getByText('Claim all'));
      expect(h.openClaim).toHaveBeenCalledWith({ kind: 'pendle' });
    });

    it('renders nothing once everything is claimed, whatever the list still says', () => {
      h.status = 'ready';
      h.listed = { '0xmarket': [listed('USDS', USDS, 12.34)] };
      renderSection();
      expect(screen.queryByTestId('portfolio-pendle-rewards')).toBeNull();
    });

    it('records what a successful claim covered: the row, or every row for Claim all', () => {
      h.status = 'ready';
      h.claims = [claim('USDS', USDS, 15), claim('SKY', SKY, 40)];
      renderSection();
      const section = within(screen.getByTestId('portfolio-pendle-rewards'));

      fireEvent.click(section.getAllByTestId('reward-claim-button')[1]);
      h.onSuccess?.();
      expect(h.markClaimed).toHaveBeenLastCalledWith([h.claims[1]]);

      fireEvent.click(section.getByText('Claim all'));
      h.onSuccess?.();
      expect(h.markClaimed).toHaveBeenLastCalledWith(h.claims);
    });
  });

  describe('when the claim cannot be prepared: the link to Pendle', () => {
    it('renders nothing until the rewards list resolves', () => {
      renderSection();
      expect(screen.queryByTestId('portfolio-pendle-rewards')).toBeNull();
    });

    it('renders nothing when the list has nothing to claim', () => {
      h.listed = { '0xmarket': [] };
      renderSection();
      expect(screen.queryByTestId('portfolio-pendle-rewards')).toBeNull();
    });

    it('lists what Pendle shows as claimable with a link out and no in-app claim', () => {
      h.listed = { '0xmarket': [listed('USDS', USDS, 12.34)] };
      h.prices = { USDS: { price: '0.9997' } };
      renderSection();

      const section = within(screen.getByTestId('portfolio-pendle-rewards'));
      expect(section.getAllByTestId('reward-row')).toHaveLength(1);
      expect(section.getByText('Sky USD')).toBeTruthy();
      expect(section.getByText('12.34')).toBeTruthy();
      // Valued through the app's price feed: 12.34 × 0.9997.
      expect(section.getByText('$12.34')).toBeTruthy();

      const link = section.getByTestId('portfolio-pendle-rewards-claim-link');
      expect(link.getAttribute('href')).toBe('https://app.pendle.finance/trade/dashboard');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(section.queryByTestId('reward-claim-button')).toBeNull();
      expect(section.queryByText('Claim all')).toBeNull();
    });

    it('adds one token up across markets into a single row', () => {
      h.listed = { '0xmarketa': [listed('USDS', USDS, 10)], '0xmarketb': [listed('USDS', USDS, 2.5)] };
      renderSection();

      const section = within(screen.getByTestId('portfolio-pendle-rewards'));
      expect(section.getAllByTestId('reward-row')).toHaveLength(1);
      expect(section.getByText('12.50')).toBeTruthy();
    });

    it('lists the largest reward first, whatever order the markets come in', () => {
      h.listed = { '0xmarketa': [listed('SKY', SKY, 0.5)], '0xmarketb': [listed('USDS', USDS, 1000)] };
      renderSection();

      const rows = within(screen.getByTestId('portfolio-pendle-rewards')).getAllByTestId('reward-row');
      expect(rows.map(row => within(row).getByText(/^(USDS|SKY)$/).textContent)).toEqual(['USDS', 'SKY']);
    });

    it('leaves the dollar line off a token the price feed does not cover', () => {
      h.listed = { '0xmarket': [listed('SKY', SKY, 40)] };
      h.prices = { USDS: { price: '0.9997' } };
      renderSection();

      const section = within(screen.getByTestId('portfolio-pendle-rewards'));
      expect(section.getByText('40.00')).toBeTruthy();
      expect(section.queryByText(/\$/)).toBeNull();
    });
  });
});
