import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

i18n.load('en', {});
i18n.activate('en');

import { POSITION_RETRY_MS } from '@/components/product/PositionCardSkeleton';
const h = vi.hoisted(() => ({
  connected: true,
  connect: vi.fn(),
  suppliedUsds: 0n as bigint,
  unread: false,
  error: null as Error | null,
  refetch: vi.fn()
}));

const openSupply = vi.fn();
const openWithdraw = vi.fn();

vi.mock('@/modules/geo-config/hooks/useJurisdictionLabel', () => ({
  useJurisdictionLabel: () => 'your jurisdiction'
}));

vi.mock('posthog-js/react', async () => {
  const posthog = (await import('posthog-js')).default;
  return { usePostHog: () => posthog };
});

vi.mock('@/modules/ui/hooks/useCustomConnectModal', () => ({ useCustomConnectModal: () => h.connect }));

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useChains: () => [{ id: 1, name: 'Ethereum' }],
    useConnection: () => ({
      address: h.connected ? '0x000000000000000000000000000000000000beef' : undefined,
      isConnected: h.connected
    })
  };
});

vi.mock('@/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks')>();
  return {
    ...actual,
    useStUsdsData: () => ({
      error: h.error,
      data: h.unread
        ? undefined
        : {
            userUsdsBalance: 30_000n * 10n ** 18n,
            userSuppliedUsds: h.suppliedUsds,
            userStUsdsBalance: h.suppliedUsds,
            // Per-second RAY rate ≈ 5% APY.
            moduleRate: 1000000001547125957863212448n
          },
      mutate: h.refetch
    })
  };
});

vi.mock('../../hooks/useStUsdsModal', () => ({
  useStUsdsModal: () => ({ openSupply, openWithdraw })
}));

vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));

// The APP-450 accrued-to-date slice has its own suite
// (StUsdsPositionCard.earnings.test.tsx); an empty wallet keeps it inert here.
vi.mock('@/modules/portfolio/hooks/useWalletEarnings', () => ({
  useWalletEarnings: () => ({
    protocols: [],
    combined: { totalEarnedUsd: 0, earnedThisMonthUsd: 0, missingFromTotal: [], missingFromMonth: [] },
    isLoading: false,
    window: { startSec: 0, endSec: 0 }
  })
}));

vi.mock('@/modules/ui/context/ConnectedContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/ui/context/ConnectedContext')>();
  return {
    ...actual,
    useConnectedContext: () => ({ isConnectedAndAcceptedTerms: h.connected })
  };
});

vi.mock('@/modules/ui/components/ConnectModal', () => ({
  ConnectModal: () => <div data-testid="connect-modal-stub" />
}));

import { AnalyticsFlowProvider } from '@/modules/analytics/context/AnalyticsFlowContext';
import { ConnectModalProvider } from '@/modules/ui/context/ConnectModalContext';
import { ConnectThenActProvider, CONTINUATION_DELAY_MS } from '@/modules/ui/context/ConnectThenActContext';
import { StUsdsPositionCard } from '../StUsdsPositionCard';
import type { ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';

const wrap = (access: ProductAccess = 'full') => (
  <I18nProvider i18n={i18n}>
    <AnalyticsFlowProvider>
      <ConnectModalProvider>
        <ConnectThenActProvider>
          <StUsdsPositionCard access={access} />
        </ConnectThenActProvider>
      </ConnectModalProvider>
    </AnalyticsFlowProvider>
  </I18nProvider>
);

describe('StUsdsPositionCard — no-position entry card', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
    h.connected = true;
    h.suppliedUsds = 0n;
  });

  it('opens the supply modal from the CTA when connected', () => {
    render(wrap());

    fireEvent.click(screen.getByTestId('stusds-supply-cta'));

    expect(openSupply).toHaveBeenCalledTimes(1);
  });

  it('keeps the CTA enabled while disconnected and routes the click into the connect flow', () => {
    vi.useFakeTimers();
    h.connected = false;
    const view = render(wrap());

    expect((screen.getByTestId('stusds-supply-cta') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('stusds-supply-cta'));
    expect(openSupply).not.toHaveBeenCalled();
    expect(screen.getByTestId('connect-modal-stub')).toBeTruthy();

    h.connected = true;
    view.rerender(wrap());
    act(() => vi.advanceTimersByTime(CONTINUATION_DELAY_MS));
    expect(openSupply).toHaveBeenCalledTimes(1);
  });
});

describe('StUsdsPositionCard in a restricted region', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    h.connected = true;
    h.suppliedUsds = 0n;
  });

  it('offers Withdraw alone, with the reason, on a position', () => {
    h.suppliedUsds = 100n * 10n ** 18n;
    render(wrap('withdraw-only'));

    expect(screen.queryByTestId('stusds-position-supply')).toBeNull();
    expect(screen.getByTestId('withdraw-only-note').textContent).toContain(
      'You can still withdraw your assets.'
    );
    fireEvent.click(screen.getByTestId('stusds-position-withdraw'));
    expect(openWithdraw).toHaveBeenCalledTimes(1);
  });

  it('asks for a wallet instead of calling a disconnected user view only', () => {
    h.connected = false;
    render(wrap('connect-wallet'));

    expect(screen.getByTestId('product-availability')).toBeTruthy();
    expect(screen.queryByTestId('restriction-learn-more')).toBeNull();
    expect(screen.queryByTestId('stusds-supply-cta')).toBeNull();
    fireEvent.click(screen.getByTestId('restriction-connect-wallet'));
    expect(h.connect).toHaveBeenCalledTimes(1);
  });

  it('is view only without a position', () => {
    render(wrap('view-only'));

    expect(screen.getByTestId('product-availability').textContent).toBe('Not available in your jurisdiction');
    expect(screen.getByTestId('restriction-learn-more')).toBeTruthy();
    expect(screen.queryByTestId('stusds-supply-cta')).toBeNull();
  });

  it('shows neither card until the state is known', () => {
    h.suppliedUsds = 100n * 10n ** 18n;
    render(wrap('loading'));

    expect(screen.queryByTestId('stusds-position-withdraw')).toBeNull();
    expect(screen.queryByTestId('stusds-supply-cta')).toBeNull();
    expect(screen.queryByTestId('product-availability')).toBeNull();
  });
});

describe('StUsdsPositionCard when the position read fails', () => {
  afterEach(() => {
    cleanup();
    h.unread = false;
    h.error = null;
    h.suppliedUsds = 0n;
  });

  it.each(['loading', 'full'] as const)('shows the error card, not an endless skeleton (%s)', access => {
    h.unread = true;
    h.error = new Error('read failed');
    render(wrap(access));

    expect(screen.getByTestId('stusds-position-card-error')).toBeTruthy();
    expect(screen.queryByTestId('stusds-position-card-skeleton')).toBeNull();
  });

  // The reads' own retries are spent by now; the card asks again by itself.
  it('retries the failed read while the error card shows', () => {
    vi.useFakeTimers();
    h.refetch.mockClear();
    h.unread = true;
    h.error = new Error('read failed');
    render(wrap('full'));
    expect(h.refetch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(POSITION_RETRY_MS);
    expect(h.refetch).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('keeps the position when only a refetch failed', () => {
    h.suppliedUsds = 100n * 10n ** 18n;
    h.error = new Error('read failed');
    render(wrap('withdraw-only'));

    expect(screen.getByTestId('stusds-position-withdraw')).toBeTruthy();
  });
});
