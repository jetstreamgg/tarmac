import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendleMarketConfig } from '@/hooks/pendle/pendle';
import { chainId, forkChainId } from '@/utils/chainId';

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
  underlyingDecimals: 18,
  expiry: 1795651200, // 26 Nov 2026
  usdsEquivalence: 'pegged'
};

import { POSITION_RETRY_MS } from '@/components/product/PositionCardSkeleton';
const h = vi.hoisted(() => ({
  chainId: 1,
  balanceChainIds: [] as (number | undefined)[],
  connected: true,
  connect: vi.fn(),
  ptBalance: 0n as bigint,
  unread: false,
  refetchBalances: vi.fn(),
  walletBalance: 0n as bigint,
  // The API's expiry stat — display-only (dates, progress). The matured
  // branch keys on the registry's market.expiry, so these specs reach it by
  // rendering a market config with a past expiry instead.
  expirySec: undefined as number | undefined,
  boost: undefined as Record<string, unknown> | undefined,
  // undefined → the rewards read has not resolved (or failed).
  rewards: undefined as Array<{ tokenSymbol: string; amount: number; formattedAmount: string }> | undefined,
  // Whether the in-app claim can be prepared; 'unavailable' falls back to the link.
  claimStatus: 'unavailable' as 'loading' | 'ready' | 'unavailable',
  // What the claim adapter offers for the market when the status is 'ready'.
  claims: [] as Array<{ tokenSymbol: string; formattedAmount: string }>
}));

const openSupply = vi.fn();
const openWithdraw = vi.fn();
const openRedeemModal = vi.fn();
const openClaim = vi.fn();
const refreshClaims = vi.fn();
const claimModal = { onSuccess: undefined as (() => void) | undefined };

vi.mock('@/modules/claim', () => ({
  usePendleClaimStatus: () => h.claimStatus,
  pendleAdapter: { useClaimable: () => ({ rewards: h.claims, isLoading: false, refresh: refreshClaims }) },
  useClaimRewardsModal: ({ onSuccess }: { onSuccess?: () => void }) => {
    claimModal.onSuccess = onSuccess;
    return { openClaim };
  }
}));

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
    useChainId: () => h.chainId,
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
    usePendleUserPtBalances: () => ({
      data: { [MARKET.marketAddress]: h.ptBalance },
      unreadMarkets: h.unread ? [MARKET.marketAddress] : [],
      isLoading: false,
      error: undefined,
      mutate: h.refetchBalances,
      dataSources: []
    }),
    usePendleClaimableRewards: () => ({
      data: h.rewards && { [MARKET.marketAddress]: h.rewards }
    }),
    usePendleMarketsApiData: () => ({
      data: { [MARKET.marketAddress]: { impliedApy: 0.0486, expirySec: h.expirySec, boost: h.boost } },
      isLoading: false,
      error: undefined,
      mutate: () => undefined,
      dataSources: []
    }),
    useTokenBalance: ({ chainId }: { chainId?: number }) => {
      h.balanceChainIds.push(chainId);
      return { data: { value: h.walletBalance }, isLoading: false };
    }
  };
});

vi.mock('../../hooks/usePendleRedeemModal', () => ({
  usePendleRedeemModal: () => ({ openRedeemModal, isRedeemable: true, ptBalance: 0n })
}));

vi.mock('../../hooks/usePendleModal', () => ({
  usePendleModal: () => ({ openSupply, openWithdraw })
}));

vi.mock('@/modules/ui/components/TokenIcon', () => ({
  TokenIcon: ({ token }: { token: { symbol: string } }) => (
    <span data-testid="token-icon" data-symbol={token.symbol} />
  )
}));

// The APP-450 accrued-to-date slice has its own suite
// (PendlePositionCard.earnings.test.tsx); an empty wallet keeps it inert here.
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
import { PendlePositionCard } from '../PendlePositionCard';
import type { ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';

const wrap = (market: PendleMarketConfig = MARKET, access: ProductAccess = 'full') => (
  <I18nProvider i18n={i18n}>
    <AnalyticsFlowProvider>
      <ConnectModalProvider>
        <ConnectThenActProvider>
          <PendlePositionCard market={market} access={access} />
        </ConnectThenActProvider>
      </ConnectModalProvider>
    </AnalyticsFlowProvider>
  </I18nProvider>
);

const renderCard = (market?: PendleMarketConfig, access?: ProductAccess) => render(wrap(market, access));

// Before MARKET's 26 Nov 2026 expiry, so the live-market specs keep passing after that date.
const BEFORE_EXPIRY_MS = Date.UTC(2026, 9, 1);

describe('PendlePositionCard', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE_EXPIRY_MS);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    h.chainId = 1;
    h.balanceChainIds = [];
    h.connected = true;
    h.ptBalance = 0n;
    h.unread = false;
    h.walletBalance = 0n;
    h.expirySec = undefined;
    h.boost = undefined;
    h.rewards = undefined;
    h.claimStatus = 'unavailable';
    h.claims = [];
    openClaim.mockClear();
    refreshClaims.mockClear();
  });

  it('shows the supply CTA card with the current rate when the user has no position', () => {
    h.walletBalance = 30_000n * 10n ** 18n;
    renderCard();

    const card = screen.getByTestId('pendle-supply-card');
    expect(card.textContent).toContain('4.86%');
    expect(card.textContent).toContain('30,000');
    expect(screen.queryByTestId('pendle-position-card')).toBeNull();
  });

  it('headlines the net rate and keeps the blurb on the fixed rate while a boost runs (APP-717)', () => {
    h.boost = {
      apr: 0.015,
      rewardSymbol: 'USDS',
      startsAt: BEFORE_EXPIRY_MS / 1000 - 86_400,
      endsAt: BEFORE_EXPIRY_MS / 1000 + 86_400
    };
    renderCard();

    const text = screen.getByTestId('pendle-supply-card').textContent ?? '';
    // 4.86% fixed + 1.50% boost, with no "APY" on the sum.
    expect(text).toMatch(/at 6\.36%(?! APY)/);
    expect(text).toContain('4.86% APY');
    expect(screen.getByTestId('fixed-yield-rate-breakdown').textContent).toBe('6.36%');
  });

  it.each(Object.entries(forkChainId))(
    'reads the wallet USDS on the Ethereum fork from fork %s, never real mainnet',
    (_, id) => {
      vi.stubEnv('VITE_USE_MOCK_WALLET', 'false');
      h.chainId = id;
      renderCard();

      expect(h.balanceChainIds.length).toBeGreaterThan(0);
      expect(h.balanceChainIds.every(read => read === chainId.tenderly)).toBe(true);
    }
  );

  it('opens the supply modal from the CTA', () => {
    renderCard();

    fireEvent.click(screen.getByTestId('pendle-supply-cta'));
    expect(openSupply).toHaveBeenCalledTimes(1);
  });

  it('keeps the CTA enabled while disconnected and routes the click into the connect flow', () => {
    vi.useFakeTimers();
    vi.setSystemTime(BEFORE_EXPIRY_MS);
    h.connected = false;
    const view = renderCard();

    expect((screen.getByTestId('pendle-supply-cta') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('pendle-supply-cta'));
    expect(openSupply).not.toHaveBeenCalled();
    expect(screen.getByTestId('connect-modal-stub')).toBeTruthy();

    h.connected = true;
    view.rerender(wrap());
    act(() => vi.advanceTimersByTime(CONTINUATION_DELAY_MS));
    expect(openSupply).toHaveBeenCalledTimes(1);
  });

  it('shows the position summary when the user holds PT', () => {
    h.ptBalance = 100_000n * 10n ** 18n;
    renderCard();

    const card = screen.getByTestId('pendle-position-card');
    expect(card.textContent).toContain('100,000'); // PT balance hero
    expect(card.textContent).toMatch(/2026/); // claim date
    expect(screen.queryByTestId('pendle-supply-card')).toBeNull();
  });

  it('opens the supply and withdraw modals from the position card', () => {
    h.ptBalance = 100_000n * 10n ** 18n;
    renderCard();

    fireEvent.click(screen.getByTestId('pendle-position-supply'));
    expect(openSupply).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('pendle-position-withdraw'));
    expect(openWithdraw).toHaveBeenCalledTimes(1);
  });

  describe('boost rewards (APP-717)', () => {
    const REWARD = { tokenSymbol: 'USDS', amount: 12.34, formattedAmount: '12.34' };
    const runningBoost = () => ({
      apr: 0.015,
      rewardSymbol: 'USDS',
      startsAt: Date.now() / 1000 - 86_400,
      endsAt: Date.now() / 1000 + 86_400
    });

    beforeEach(() => {
      h.ptBalance = 100_000n * 10n ** 18n;
    });

    it('shows the claimable amount and a Claim on Pendle link beside Withdraw', () => {
      h.rewards = [REWARD];
      renderCard();

      expect(screen.getByTestId('pendle-claimable-rewards').textContent).toBe('12.34');
      const claim = screen.getByTestId('pendle-position-claim') as HTMLAnchorElement;
      expect(claim.textContent).toBe('Claim on Pendle');
      expect(claim.href).toBe('https://app.pendle.finance/trade/dashboard');
      expect(claim.target).toBe('_blank');
      // It shares the secondary row with Withdraw; Supply keeps working above.
      expect(claim.parentElement).toBe(screen.getByTestId('pendle-position-withdraw').parentElement);
      expect(screen.getByTestId('pendle-position-supply').parentElement).not.toBe(claim.parentElement);
    });

    it('shows a dash and no link while a boost runs but nothing is claimable yet', () => {
      h.boost = runningBoost();
      h.rewards = [];
      renderCard();

      const card = screen.getByTestId('pendle-position-card');
      expect(card.textContent).toContain('Claimable rewards');
      expect(screen.queryByTestId('pendle-claimable-rewards')).toBeNull();
      expect(screen.queryByTestId('pendle-position-claim')).toBeNull();
    });

    it('leaves the card as it was with no boost and nothing to claim', () => {
      h.rewards = [];
      renderCard();

      const card = screen.getByTestId('pendle-position-card');
      expect(card.textContent).not.toContain('Claimable rewards');
      expect(screen.queryByTestId('pendle-position-claim')).toBeNull();
      expect(screen.getByTestId('pendle-position-supply').parentElement).toBe(
        screen.getByTestId('pendle-position-withdraw').parentElement
      );
    });

    it('shows no rewards row or link when the rewards read has not resolved or failed', () => {
      h.boost = runningBoost();
      renderCard();

      // No dash either: it would read as "nothing to claim".
      expect(screen.getByTestId('pendle-position-card').textContent).not.toContain('Claimable rewards');
      expect(screen.queryByTestId('pendle-position-claim')).toBeNull();
    });

    it('keeps the link on a matured position with rewards left to claim', () => {
      h.rewards = [REWARD];
      renderCard({ ...MARKET, expiry: 1_700_000_000 });

      const card = screen.getByTestId('pendle-matured-position-card');
      expect(card.textContent).toContain('Claimable rewards');
      expect(screen.getByTestId('pendle-position-claim')).toBeTruthy();
      expect(screen.getByTestId('pendle-matured-redeem-button')).toBeTruthy();
    });

    describe('when the claim can be made in the app', () => {
      beforeEach(() => {
        h.claimStatus = 'ready';
      });

      it('shows what the claim pays and opens the claim modal for this market', () => {
        // The list and the distributor can disagree; the claim amount wins.
        h.rewards = [REWARD];
        h.claims = [{ tokenSymbol: 'USDS', formattedAmount: '15.00' }];
        renderCard();

        expect(screen.getByTestId('pendle-claimable-rewards').textContent).toBe('15.00');
        const claim = screen.getByTestId('pendle-position-claim');
        expect(claim.tagName).toBe('BUTTON');
        expect(claim.textContent).toBe('Claim rewards');
        expect(claim.parentElement).toBe(screen.getByTestId('pendle-position-withdraw').parentElement);

        fireEvent.click(claim);
        expect(openClaim).toHaveBeenCalledWith({
          kind: 'pendle-market',
          marketAddress: MARKET.marketAddress
        });

        // A successful claim refreshes the reads.
        claimModal.onSuccess?.();
        expect(refreshClaims).toHaveBeenCalledTimes(1);
      });

      it('shows a dash and no button once everything has been claimed, whatever the list still says', () => {
        h.boost = runningBoost();
        h.rewards = [REWARD];
        renderCard();

        expect(screen.getByTestId('pendle-position-card').textContent).toContain('Claimable rewards');
        expect(screen.queryByTestId('pendle-claimable-rewards')).toBeNull();
        expect(screen.queryByTestId('pendle-position-claim')).toBeNull();
      });

      it('offers the claim on a matured position too', () => {
        h.claims = [{ tokenSymbol: 'USDS', formattedAmount: '15.00' }];
        renderCard({ ...MARKET, expiry: 1_700_000_000 });

        expect(screen.getByTestId('pendle-position-claim').textContent).toBe('Claim rewards');
      });
    });

    it('shows no rewards row while the claim is still being prepared', () => {
      h.claimStatus = 'loading';
      h.boost = runningBoost();
      h.rewards = [REWARD];
      renderCard();

      expect(screen.getByTestId('pendle-position-card').textContent).not.toContain('Claimable rewards');
      expect(screen.queryByTestId('pendle-position-claim')).toBeNull();
    });
  });

  describe('matured market', () => {
    const MATURED_SEC = 1_700_000_000; // 2023
    // Maturity is the registry's call (the engine and redeem hook read
    // market.expiry); the API stat only feeds display labels.
    const MATURED_MARKET: PendleMarketConfig = { ...MARKET, expiry: MATURED_SEC };

    it('mirrors the live card: PT hero, accrued, claim amount and an ended rate', () => {
      h.expirySec = MATURED_SEC;
      h.ptBalance = 100_184n * 10n ** 18n;
      renderCard(MATURED_MARKET);

      const card = screen.getByTestId('pendle-matured-position-card');
      expect(card.textContent).toContain('100,184');
      expect(card.textContent).toContain('Accrued to date');
      expect(screen.getByTestId('pendle-accrued-to-date')).toBeTruthy();
      expect(card.textContent).toContain("You'll claim");
      expect(card.textContent).toContain('Ended');
      expect(card.textContent).toContain('Your position matured on');
      // Same symbols as the live card: the PT on the hero, USDS (pegged) on the claim.
      const symbols = Array.from(card.querySelectorAll('[data-testid="token-icon"]')).map(el =>
        el.getAttribute('data-symbol')
      );
      expect(symbols).toContain('PT-USDG');
      expect(symbols).toContain('USDS');
      // The active-position actions are gone — claiming is the only move.
      expect(screen.queryByTestId('pendle-position-supply')).toBeNull();
      expect(screen.queryByTestId('pendle-position-withdraw')).toBeNull();
    });

    it('opens the redeem modal from the Claim CTA', () => {
      h.expirySec = MATURED_SEC;
      h.ptBalance = 100_184n * 10n ** 18n;
      renderCard(MATURED_MARKET);

      fireEvent.click(screen.getByTestId('pendle-matured-redeem-button'));
      expect(openRedeemModal).toHaveBeenCalledTimes(1);
    });

    it('shows the closed-market state — never the supply pitch — when a connected user holds nothing', () => {
      h.expirySec = MATURED_SEC;
      h.ptBalance = 0n;
      renderCard(MATURED_MARKET);

      const card = screen.getByTestId('pendle-matured-closed-card');
      expect(card.textContent).toContain('This market has matured');
      expect(card.textContent).toContain('no longer accepts deposits');
      expect(card.textContent).not.toContain('Connect your wallet');
      // The page is reachable without a wallet now; a Supply CTA here would
      // open a modal that cannot quote against a matured market.
      expect(screen.queryByTestId('pendle-supply-card')).toBeNull();
      expect(screen.queryByTestId('pendle-supply-cta')).toBeNull();
      expect(screen.queryByTestId('pendle-matured-position-card')).toBeNull();
    });

    it('shows the same closed state while disconnected, plus a nudge to connect', () => {
      h.expirySec = MATURED_SEC;
      h.connected = false;
      h.ptBalance = 0n;
      renderCard(MATURED_MARKET);

      // A zero balance with no wallet means unknown, not empty — and every
      // in-app route to this page requires holding matured PT.
      const card = screen.getByTestId('pendle-matured-closed-card');
      expect(card.textContent).toContain('no longer accepts deposits');
      expect(card.textContent).toContain('Connect your wallet to check');
      expect(screen.queryByTestId('pendle-supply-cta')).toBeNull();
    });
  });

  it.each([
    ['live', MARKET],
    ['matured', { ...MARKET, expiry: 1_700_000_000 }]
  ])('shows the error card, not an empty position, when a %s balance is unread', (_state, market) => {
    h.unread = true;
    for (const access of ['loading', 'full'] as const) {
      renderCard(market, access);

      expect(screen.getByTestId('pendle-position-card-error')).toBeTruthy();
      expect(screen.queryByTestId('pendle-supply-card')).toBeNull();
      expect(screen.queryByTestId('pendle-matured-closed-card')).toBeNull();
      cleanup();
    }
  });

  // The reads' own retries are spent by now; the card asks again by itself.
  it('retries the failed read while the error card shows', () => {
    vi.useFakeTimers();
    h.refetchBalances.mockClear();
    h.unread = true;
    renderCard(MARKET, 'full');
    expect(h.refetchBalances).not.toHaveBeenCalled();

    vi.advanceTimersByTime(POSITION_RETRY_MS);
    expect(h.refetchBalances).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  describe('in a restricted region', () => {
    it('offers Withdraw alone, with the Fixed Yield reason, on a position', () => {
      h.ptBalance = 100_000n * 10n ** 18n;
      renderCard(MARKET, 'withdraw-only');

      expect(screen.queryByTestId('pendle-position-supply')).toBeNull();
      expect(screen.getByTestId('withdraw-only-note').textContent).toContain(
        "Supplying isn't available in your jurisdiction. You can withdraw now at the current position value or claim the full amount at maturity."
      );
      fireEvent.click(screen.getByTestId('pendle-position-withdraw'));
      expect(openWithdraw).toHaveBeenCalledTimes(1);
    });

    // Withdraw is the card's main action once Supply is gone, as on the other four products.
    it.each([
      ['withdraw-only', true],
      ['full', false]
    ] as const)('styles Withdraw as the primary action only when %s', (access, isPrimary) => {
      h.ptBalance = 100_000n * 10n ** 18n;
      renderCard(MARKET, access);

      const primary = 'from-button-gradient-start';
      expect(screen.getByTestId('pendle-position-withdraw').className.includes(primary)).toBe(isPrimary);
      if (!isPrimary) expect(screen.getByTestId('pendle-position-supply').className).toContain(primary);
    });

    it('keeps the rewards claim beside Withdraw', () => {
      h.ptBalance = 100_000n * 10n ** 18n;
      h.rewards = [{ tokenSymbol: 'USDS', amount: 12.34, formattedAmount: '12.34' }];
      renderCard(MARKET, 'withdraw-only');

      expect(screen.getByTestId('pendle-position-claim')).toBeTruthy();
      expect(screen.getByTestId('pendle-position-withdraw')).toBeTruthy();
      expect(screen.queryByTestId('pendle-position-supply')).toBeNull();
    });

    it('asks for a wallet instead of calling a disconnected user view only', () => {
      h.connected = false;
      renderCard(MARKET, 'connect-wallet');

      expect(screen.getByTestId('product-availability')).toBeTruthy();
      expect(screen.queryByTestId('restriction-learn-more')).toBeNull();
      expect(screen.queryByTestId('pendle-supply-cta')).toBeNull();
      fireEvent.click(screen.getByTestId('restriction-connect-wallet'));
      expect(h.connect).toHaveBeenCalledTimes(1);
    });

    it('is view only without a position', () => {
      renderCard(MARKET, 'view-only');

      expect(screen.getByTestId('product-availability').textContent).toBe(
        'Not available in your jurisdiction'
      );
      expect(screen.getByTestId('restriction-learn-more')).toBeTruthy();
      expect(screen.queryByTestId('pendle-supply-cta')).toBeNull();
    });

    it('keeps Claim on a matured position', () => {
      h.ptBalance = 100_000n * 10n ** 18n;
      renderCard({ ...MARKET, expiry: 1_700_000_000 }, 'withdraw-only');

      fireEvent.click(screen.getByTestId('pendle-matured-redeem-button'));
      expect(openRedeemModal).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('withdraw-only-note')).toBeNull();
    });

    it('shows neither card until the state is known', () => {
      h.ptBalance = 100_000n * 10n ** 18n;
      renderCard(MARKET, 'loading');

      expect(screen.queryByTestId('pendle-position-card')).toBeNull();
      expect(screen.queryByTestId('pendle-supply-card')).toBeNull();
    });
  });
});
