import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

i18n.load('en', {});
i18n.activate('en');

const TEST_ADDRESS = '0xc12f7C1F2DCE119e2d0b77D65eC479Bfc32b0327' as const;

// Mutable savings balance — drives which card the router renders. An unresolved
// read (data undefined) holds the slot: skeleton while in flight, error card if
// the read failed.
import { POSITION_RETRY_MS } from '@/components/product/PositionCardSkeleton';
const h = vi.hoisted(() => ({
  savingsBalance: 0n as bigint,
  savingsUnresolved: false,
  savingsError: null as Error | null,
  positionReadFailed: false,
  // What the wallet's own balance read says; 'auto' follows `savingsBalance`.
  holds: 'auto' as boolean | undefined | 'auto',
  refetchSavings: vi.fn(),
  launch: vi.fn()
}));

vi.mock('@/modules/geo-config/hooks/useJurisdictionLabel', () => ({
  useJurisdictionLabel: () => 'your jurisdiction'
}));

// Geo access has its own suite (supplyLaunch.test.tsx); supply is open here.
vi.mock('@/modules/geo-config/hooks/useSupplyGuard', () => ({ useSupplyGuard: () => () => true }));

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useChainId: () => 1,
    useConnection: () => ({ address: TEST_ADDRESS, isConnected: true, isConnecting: false })
  };
});

vi.mock('@/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks')>();
  return {
    ...actual,
    useSavingsData: () => ({
      data: h.savingsUnresolved
        ? undefined
        : { userSavingsBalance: h.savingsBalance, userNstBalance: 0n, savingsRate: 0n, savingsTvl: 0n },
      hasPosition: h.savingsUnresolved ? undefined : h.holds === 'auto' ? h.savingsBalance > 0n : h.holds,
      positionReadFailed: h.positionReadFailed,
      error: h.savingsError,
      isLoading: h.savingsUnresolved && !h.savingsError,
      mutate: h.refetchSavings,
      dataSources: []
    }),
    useTokenBalance: () => ({ data: { value: 0n }, refetch: vi.fn() }),
    useOverallSkyData: () => ({ data: { skySavingsRatecRate: '0.0375' } })
  };
});

// The live-accrual rate would otherwise reach for the chain (sUSDS `ssr`).
// 3.75% expressed per second.
vi.mock('../hooks/useSavingsAccrualRate', () => ({
  useSavingsAccrualRate: () => Math.expm1(Math.log1p(0.0375) / (365 * 24 * 60 * 60))
}));

// Stub the leaf cards/bodies — routing is the unit under test, not their internals.
vi.mock('./SavingsSupplyCard', () => ({
  SavingsSupplyCard: ({ viewOnly }: { viewOnly: boolean }) => (
    <div data-testid="savings-supply-card" data-view-only={viewOnly} />
  )
}));
vi.mock('./SavingsModalForm', () => ({
  SavingsModalForm: ({ flow }: { flow: string }) => <div data-testid={`mock-modal-form-${flow}`} />
}));

// The has-position card opens the shared modal via launch() — capture it.
vi.mock('@/modules/ui/context/TransactionContext', () => ({
  useTransaction: () => ({
    launch: h.launch,
    updateModalContent: vi.fn(),
    isModalOpen: false,
    txCallbacks: { onMutate: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() },
    txStatus: 'idle'
  })
}));

vi.mock('@/modules/ui/components/TokenIcon', () => ({
  TokenIcon: () => null
}));

// The card reads "Accrued to date" from the APP-450 aggregator; the aggregator
// itself is covered by its own suite, so hand it a literal slice here.
const earningsHolder = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('@/modules/portfolio/hooks/useWalletEarnings', () => ({
  useWalletEarnings: () => earningsHolder.value
}));

import { SavingsPositionCard } from './SavingsPositionCard';
import type { ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';
import { combineWalletEarnings } from '@/modules/portfolio/earnings/combineWalletEarnings';
import {
  notAvailable,
  ok,
  type ProtocolEarnings,
  type WalletEarnings
} from '@/modules/portfolio/earnings/types';

const savingsEarnings = (totalEarned: ProtocolEarnings['totalEarned']): WalletEarnings => {
  const protocols: ProtocolEarnings[] = [
    {
      id: 'savings',
      rowIds: ['savings'],
      totalEarned,
      earnedThisMonth: totalEarned,
      coverage: 'mainnet-only',
      isLoading: false,
      error: null
    }
  ];
  return {
    protocols,
    combined: combineWalletEarnings(protocols),
    isLoading: false,
    window: { startSec: 0, endSec: 0 }
  };
};

const renderCard = (access: ProductAccess = 'full') =>
  render(
    <I18nProvider i18n={i18n}>
      <SavingsPositionCard access={access} />
    </I18nProvider>
  );

describe('SavingsPositionCard — position routing', () => {
  beforeEach(() => {
    h.savingsBalance = 0n;
    h.savingsUnresolved = false;
    h.savingsError = null;
    h.positionReadFailed = false;
    h.holds = 'auto';
    h.launch.mockClear();
    earningsHolder.value = savingsEarnings(ok({ usd: 46.4 }));
  });
  afterEach(() => cleanup());

  it('holds the slot with a skeleton while the position read is in flight', () => {
    h.savingsUnresolved = true;
    renderCard();

    expect(screen.queryByTestId('savings-position-card-skeleton')).not.toBeNull();
    expect(screen.queryByTestId('savings-supply-card')).toBeNull();
    expect(screen.queryByTestId('savings-position-card')).toBeNull();
  });

  it('settles a failed position read on the error card, not an endless skeleton', () => {
    h.savingsUnresolved = true;
    h.savingsError = new Error('read failed');
    renderCard();

    expect(screen.queryByTestId('savings-position-card-error')).not.toBeNull();
    expect(screen.queryByTestId('savings-position-card-skeleton')).toBeNull();
    expect(screen.queryByTestId('savings-supply-card')).toBeNull();
  });

  // The reads' own retries are spent by now; the card asks again by itself.
  it('retries the failed read while the error card shows', () => {
    vi.useFakeTimers();
    h.refetchSavings.mockClear();
    h.positionReadFailed = true;
    renderCard();
    expect(h.refetchSavings).not.toHaveBeenCalled();

    vi.advanceTimersByTime(POSITION_RETRY_MS);
    expect(h.refetchSavings).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  // A retry puts the wallet's balance read back to pending with no error, while
  // the rate reads keep `data` defined with the balance at its 0n fallback.
  it.each(['full', 'view-only'] as const)(
    'holds the skeleton, not the supply card, while the balance read is retried (%s)',
    access => {
      h.holds = undefined;
      renderCard(access);

      expect(screen.getByTestId('savings-position-card-skeleton')).toBeTruthy();
      expect(screen.queryByTestId('savings-supply-card')).toBeNull();
    }
  );

  // On an L2 the sUSDS balance is known while its USDS value is being asked again.
  it('holds the skeleton for an L2 holder while the conversion is retried', () => {
    h.holds = true;
    renderCard('full');

    expect(screen.getByTestId('savings-position-card-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('savings-supply-card')).toBeNull();
  });

  it('shows the supply card once the balance is known to be empty', () => {
    h.holds = false;
    renderCard('full');

    expect(screen.getByTestId('savings-supply-card')).toBeTruthy();
  });

  // The 0n fallback must not read as an empty position, and an L2
  // holder whose balance has no USDS value must not be left on the skeleton.
  it.each(['loading', 'withdraw-only', 'full'] as const)(
    'shows the error card when the position read failed (%s)',
    access => {
      h.positionReadFailed = true;
      renderCard(access);

      expect(screen.getByTestId('savings-position-card-error')).toBeTruthy();
      expect(screen.queryByTestId('savings-position-card-skeleton')).toBeNull();
      expect(screen.queryByTestId('savings-supply-card')).toBeNull();
    }
  );

  it('renders the no-position "Supply" card when the savings balance is zero', () => {
    h.savingsBalance = 0n;
    renderCard();

    expect(screen.queryByTestId('savings-supply-card')).not.toBeNull();
    expect(screen.queryByTestId('savings-position-card')).toBeNull();
  });

  it('renders the "My position" card with Supply and Withdraw buttons when the savings balance is positive', () => {
    h.savingsBalance = 100n * 10n ** 18n;
    renderCard();

    expect(screen.queryByTestId('savings-position-card')).not.toBeNull();
    expect(screen.queryByTestId('savings-supply-card')).toBeNull();
    expect(screen.queryByTestId('savings-position-supply')).not.toBeNull();
    expect(screen.queryByTestId('savings-position-withdraw')).not.toBeNull();
  });

  // APP-450 scope extension: "Accrued to date" renders the Portfolio's savings
  // slice instead of the placeholder dash.
  it('renders the accrued-to-date figure from the wallet earnings slice', () => {
    h.savingsBalance = 100n * 10n ** 18n;
    renderCard();

    const stat = screen.getByTestId('savings-accrued-to-date');
    expect(stat.textContent).toContain('$46.40');
    // The mainnet-only coverage note is announced-class, never an error mark.
    expect(screen.queryByTestId('earnings-info')).not.toBeNull();
    expect(screen.queryByTestId('earnings-partial')).toBeNull();
  });

  it('renders a self-explaining dash when the savings figure is unavailable', () => {
    h.savingsBalance = 100n * 10n ** 18n;
    earningsHolder.value = savingsEarnings(notAvailable('source-error'));
    renderCard();

    expect(screen.getByTestId('savings-accrued-to-date').textContent).toBe('—');
  });

  it('hands the hero the SSR, so the position accrues on screen', () => {
    h.savingsBalance = 100n * 10n ** 18n;
    renderCard();

    // 100 USDS at 3.75% earns its 7th decimal about once a second, so that's
    // the digit the counter rolls — padded, not trimmed, so it can't reflow.
    // Both sides of the point are digit windows while the figure is live.
    expect(screen.getAllByTestId('rolling-digits').map(figure => figure.textContent)).toEqual([
      '100',
      '0000000'
    ]);
  });

  it('opens the "Supply to Sky Savings" editable modal (entry descriptor) on Supply', () => {
    h.savingsBalance = 100n * 10n ** 18n;
    renderCard();

    fireEvent.click(screen.getByTestId('savings-position-supply'));

    expect(h.launch).toHaveBeenCalledTimes(1);
    const config = h.launch.mock.calls[0][0];
    expect(config.title).toBe('Supply to Sky Savings');
    // The wallet/status screen reads "Confirm in the wallet" (Figma 527:8273).
    expect(config.transactionTitle).toBe('Confirm in the wallet');
    // It's the editable entry flow, not a read-only review.
    expect(config.entry).toBeDefined();
    expect(config.entry.confirmLabel).toBe('Review');
    expect(config.entry.confirmDisabled).toBe(true);
    // The editable body is hosted OUTSIDE the dialog (backgroundContent) so its
    // in-flight hook survives minimize — not inside entry.content.
    expect(config.entry.content).toBeUndefined();
    expect(config.backgroundContent).toBeDefined();
    expect(config.backgroundContent.props.flow).toBe('supply');
  });

  it('opens the "Withdraw from Sky Savings" editable modal (entry descriptor) on Withdraw', () => {
    h.savingsBalance = 100n * 10n ** 18n;
    renderCard();

    fireEvent.click(screen.getByTestId('savings-position-withdraw'));

    expect(h.launch).toHaveBeenCalledTimes(1);
    const config = h.launch.mock.calls[0][0];
    expect(config.title).toBe('Withdraw from Sky Savings');
    expect(config.transactionTitle).toBe('Confirm in the wallet');
    expect(config.entry).toBeDefined();
    expect(config.entry.confirmLabel).toBe('Review');
    expect(config.entry.confirmDisabled).toBe(true);
    expect(config.entry.content).toBeUndefined();
    expect(config.backgroundContent).toBeDefined();
    expect(config.backgroundContent.props.flow).toBe('withdraw');
  });

  describe('in a restricted region', () => {
    it('offers Withdraw alone, with the reason, on a position', () => {
      h.savingsBalance = 100n * 10n ** 18n;
      renderCard('withdraw-only');

      expect(screen.queryByTestId('savings-position-supply')).toBeNull();
      expect(screen.getByTestId('withdraw-only-note').textContent).toContain(
        "Supplying isn't available in your jurisdiction. You can still withdraw your assets."
      );

      fireEvent.click(screen.getByTestId('savings-position-withdraw'));
      expect(h.launch.mock.calls[0][0].title).toBe('Withdraw from Sky Savings');
    });

    it.each(['view-only', 'connect-wallet'] as const)('shows the view-only supply card when %s', access => {
      renderCard(access);
      expect(screen.getByTestId('savings-supply-card').dataset.viewOnly).toBe('true');
    });

    it('holds the slot until the state is known, position or not', () => {
      h.savingsBalance = 100n * 10n ** 18n;
      renderCard('loading');

      expect(screen.getByTestId('savings-position-card-skeleton')).toBeTruthy();
      expect(screen.queryByTestId('savings-position-card')).toBeNull();
    });

    // L2: the sUSDS balance lands before its USDS value.
    it('holds the slot for a holder whose position value is still loading', () => {
      renderCard('withdraw-only');

      expect(screen.getByTestId('savings-position-card-skeleton')).toBeTruthy();
      expect(screen.queryByTestId('savings-supply-card')).toBeNull();
    });
  });

  it('shows no restriction note where the region can supply', () => {
    h.savingsBalance = 100n * 10n ** 18n;
    renderCard();
    expect(screen.queryByTestId('withdraw-only-note')).toBeNull();
  });
});
