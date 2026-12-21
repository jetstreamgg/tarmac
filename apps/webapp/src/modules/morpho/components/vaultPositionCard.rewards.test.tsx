import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Token } from '@/hooks';

i18n.load('en', {});
i18n.activate('en');

const USER = '0xc12f7C1F2DCE119e2d0b77D65eC479Bfc32b0327' as const;
// A real registry vault: useMerklRewards only keeps tokens whose breakdown
// reason names a known Morpho vault, so a placeholder address wouldn't parse.
const VAULT = '0xE15fcC81118895b67b6647BBd393182dF44E11E0' as const;
const USDS = '0xdC035D45d973E3EC169d2276DDab16f1e407384F' as const;

/**
 * The campaign accrued 0.04 USDS lifetime and 0.02 of it has already been
 * claimed, so 0.02 is what another `claim` would pay out. This is the shape
 * that produced APP-442: the card read the 0.04 while the claim modal quoted
 * the 0.02 the distributor actually sends.
 */
const GROSS = '40000000000000000';
const CLAIMED = '20000000000000000';

// Unresolved vault read (data undefined) holds the card slot: skeleton while in
// flight, error card if the read failed.
import { POSITION_RETRY_MS } from '@/components/product/PositionCardSkeleton';
const h = vi.hoisted(() => ({
  vaultUnresolved: false,
  positionReadFailed: false,
  // The wallet's own shares read is pending (a retry of one that rejected).
  sharesUnread: false,
  refetchVault: vi.fn(),
  // 8.24 USDS supplied: enough of a position to render the "My position" card.
  userAssets: 8_240_000_000_000_000_000n
}));

const merklPayload = (claimed = CLAIMED) => [
  {
    chain: { id: 1, name: 'Ethereum', icon: '', endOfDisputePeriod: 0, liveCampaigns: 1 },
    rewards: [
      {
        root: '0xroot',
        distributionChainId: 1,
        recipient: USER,
        amount: GROSS,
        claimed,
        pending: '0',
        proofs: ['0xproof'],
        token: { address: USDS, chainId: 1, symbol: 'USDS', decimals: 18, price: 1 },
        breakdowns: [
          {
            root: '0xroot',
            distributionChainId: 1,
            reason: `MorphoSupply_${VAULT}`,
            amount: GROSS,
            claimed,
            pending: '0',
            campaignId: '0xcampaign',
            subCampaignId: ''
          }
        ]
      }
    ]
  }
];

vi.mock('@/modules/geo-config/hooks/useJurisdictionLabel', () => ({
  useJurisdictionLabel: () => 'your jurisdiction'
}));

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useChainId: () => 1,
    useChains: () => [{ id: 1 }],
    useConnection: () => ({ address: USER, isConnected: true, isConnecting: false }),
    // The claim adapter's recently-claimed filter; an empty result leaves the
    // reward in place.
    useReadContracts: () => ({ data: undefined, isLoading: false, error: null, refetch: () => {} })
  };
});

vi.mock('@/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks')>();
  return {
    ...actual,
    getTokenDecimals: () => 18,
    useErc4626VaultData: () => ({
      data: h.vaultUnresolved ? undefined : { userAssets: h.userAssets },
      hasPosition: h.vaultUnresolved || h.sharesUnread ? undefined : h.userAssets > 0n,
      positionReadFailed: h.positionReadFailed,
      mutate: h.refetchVault
    }),
    useVaultMarketData: () => ({ data: { rate: { netRate: 0.05 } } })
  };
});

vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));
vi.mock('./VaultSupplyCard', () => ({
  VaultSupplyCard: ({ viewOnly }: { viewOnly: boolean }) => (
    <div data-testid="vault-supply-card-stub" data-view-only={viewOnly} />
  )
}));
vi.mock('../hooks/useVaultModal', () => ({
  useVaultModal: () => ({ openSupply: () => {}, openWithdraw: () => {} })
}));
vi.mock('@/modules/claim', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/claim')>();
  return { ...actual, useClaimRewardsModal: () => ({ openClaim: () => {} }) };
});

// The card reads "Accrued to date" from the APP-450 aggregator; hand it a
// literal per-vault slice so this suite never fires the aggregator's queries.
const earningsHolder = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('@/modules/portfolio/hooks/useWalletEarnings', () => ({
  useWalletEarnings: () => earningsHolder.value
}));

import { merklAdapter } from '@/modules/claim';
import { VaultPositionCard } from './VaultPositionCard';
import type { ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';
import { combineWalletEarnings } from '@/modules/portfolio/earnings/combineWalletEarnings';
import {
  morphoVaultSourceId,
  notAvailable,
  ok,
  type ProtocolEarnings,
  type WalletEarnings
} from '@/modules/portfolio/earnings/types';

const vaultEarnings = (
  totalEarned: ProtocolEarnings['totalEarned'],
  coverage?: ProtocolEarnings['coverage']
): WalletEarnings => {
  const protocols: ProtocolEarnings[] = [
    {
      id: morphoVaultSourceId(VAULT),
      label: 'USDS Flagship',
      rowIds: [`vault-morpho-${VAULT.toLowerCase()}`],
      totalEarned,
      earnedThisMonth: totalEarned,
      ...(coverage ? { coverage } : {}),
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

const usds = { symbol: 'USDS', name: 'USDS', address: { 1: USDS } } as unknown as Token;

const renderCard = (access: ProductAccess = 'full') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider i18n={i18n}>
        <VaultPositionCard vaultAddress={VAULT} assetToken={usds} vaultName="USDS Flagship" access={access} />
      </I18nProvider>
    </QueryClientProvider>
  );

  /**
   * Resolves once the Merkl read has actually landed. Asserting the ABSENCE of
   * a claim button is otherwise indistinguishable from asserting it before the
   * fetch resolved, which would pass against the bug as happily as against the
   * fix.
   */
  const settled = () =>
    vi.waitFor(() =>
      expect(
        client
          .getQueryCache()
          .getAll()
          .some(q => String(q.queryKey[0]).includes('reward') && q.state.status === 'success')
      ).toBe(true)
    );

  return { settled };
};

const stubMerkl = (claimed?: string) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(merklPayload(claimed)), { status: 200 }))
  );

describe('VaultPositionCard in a restricted region', () => {
  beforeEach(() => {
    stubMerkl();
    h.vaultUnresolved = false;
    h.positionReadFailed = false;
    h.userAssets = 8_240_000_000_000_000_000n;
    earningsHolder.value = vaultEarnings(ok({ usd: 875.1 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
    h.userAssets = 8_240_000_000_000_000_000n;
  });

  it('keeps Withdraw and Claim, without Supply, on a position', async () => {
    const { settled } = renderCard('withdraw-only');
    await settled();

    expect(await screen.findByTestId('vault-position-claim')).toBeTruthy();
    expect(screen.getByTestId('vault-position-withdraw')).toBeTruthy();
    expect(screen.queryByTestId('vault-position-supply')).toBeNull();
    expect(screen.getByTestId('withdraw-only-note').textContent).toContain(
      "Supplying isn't available in your jurisdiction. You can still withdraw your assets."
    );
  });

  it('shows the view-only supply card without a position', () => {
    h.userAssets = 0n;
    renderCard('view-only');
    expect(screen.getByTestId('vault-supply-card-stub').dataset.viewOnly).toBe('true');
  });

  it('holds the slot until the state is known', () => {
    renderCard('loading');

    expect(screen.getByTestId('vault-position-card-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('vault-position-withdraw')).toBeNull();
  });
});

describe('VaultPositionCard held slot (APP-491)', () => {
  beforeEach(() => {
    stubMerkl();
    h.vaultUnresolved = false;
    h.positionReadFailed = false;
    earningsHolder.value = vaultEarnings(ok({ usd: 875.1 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  it('holds the slot with a skeleton while the position read is in flight', () => {
    h.vaultUnresolved = true;
    renderCard();

    expect(screen.queryByTestId('vault-position-card-skeleton')).not.toBeNull();
    expect(screen.queryByTestId('vault-position-card-error')).toBeNull();
  });

  it('settles a failed position read on the error card, not an endless skeleton', () => {
    h.vaultUnresolved = true;
    h.positionReadFailed = true;
    renderCard();

    expect(screen.queryByTestId('vault-position-card-error')).not.toBeNull();
    expect(screen.queryByTestId('vault-position-card-skeleton')).toBeNull();
  });

  // The reads' own retries are spent by now; the card asks again by itself.
  it('retries the failed read while the error card shows', () => {
    vi.useFakeTimers();
    h.refetchVault.mockClear();
    h.vaultUnresolved = true;
    h.positionReadFailed = true;
    renderCard();
    expect(h.refetchVault).not.toHaveBeenCalled();

    vi.advanceTimersByTime(POSITION_RETRY_MS);
    expect(h.refetchVault).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  // The vault's own reads keep `data` defined, with the wallet's shares at 0n.
  it('holds the skeleton, not the supply card, while the wallet read is retried', () => {
    const held = h.userAssets;
    h.sharesUnread = true;
    h.userAssets = 0n;
    renderCard();
    h.sharesUnread = false;
    h.userAssets = held;

    expect(screen.queryByTestId('vault-position-card-skeleton')).not.toBeNull();
    expect(screen.queryByTestId('vault-supply-card-stub')).toBeNull();
  });
});

describe('VaultPositionCard claimable rewards (APP-442)', () => {
  beforeEach(() => {
    stubMerkl();
    h.vaultUnresolved = false;
    h.positionReadFailed = false;
    earningsHolder.value = vaultEarnings(ok({ usd: 875.1 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  it('shows the unclaimed remainder, not the gross campaign total', async () => {
    renderCard();

    expect(await screen.findByText('0.02')).toBeTruthy();
    expect(screen.queryByText('0.04')).toBeNull();
  });

  it('matches the amount the claim modal quotes for the same vault', async () => {
    renderCard();
    await screen.findByText('0.02');

    // Same source of truth as the modal body: whatever the adapter yields for
    // this vault scope is what the card must be rendering.
    const { result } = await import('@testing-library/react').then(({ renderHook }) =>
      renderHook(() => merklAdapter.useClaimable({ kind: 'vault', vaultAddress: VAULT }), {
        wrapper: ({ children }) => (
          <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            {children}
          </QueryClientProvider>
        )
      })
    );

    await vi.waitFor(() => expect(result.current.rewards.length).toBe(1));
    expect(screen.getByText(result.current.rewards[0].formattedAmount)).toBeTruthy();
  });

  it('offers Claim rewards while something is unclaimed', async () => {
    renderCard();

    expect(await screen.findByTestId('vault-position-claim')).toBeTruthy();
  });

  it('dashes the stat and drops the Claim button once the campaign is fully claimed', async () => {
    stubMerkl(GROSS);
    const { settled } = renderCard();
    await settled();

    expect(screen.getByTestId('vault-position-withdraw')).toBeTruthy();
    expect(screen.queryByTestId('vault-position-claim')).toBeNull();
    expect(screen.queryByText('0.04')).toBeNull();
  });

  // APP-450 scope extension: "Accrued to date" renders this vault's slice.
  it('renders the accrued-to-date figure from the wallet earnings slice', () => {
    renderCard();

    expect(screen.getByTestId('vault-accrued-to-date').textContent).toContain('$875.10');
  });

  it("announces a non-Flagship vault's missing rewards without error styling", () => {
    earningsHolder.value = vaultEarnings(ok({ usd: 12 }), 'rewards-not-included');
    renderCard();

    const stat = screen.getByTestId('vault-accrued-to-date');
    expect(stat.textContent).toContain('$12.00');
    expect(screen.queryByTestId('earnings-info')).not.toBeNull();
    expect(screen.queryByTestId('earnings-partial')).toBeNull();
  });

  it('renders a self-explaining dash when the vault figure is unavailable', () => {
    earningsHolder.value = vaultEarnings(notAvailable('reconciliation-failed'));
    renderCard();

    expect(screen.getByTestId('vault-accrued-to-date').textContent).toBe('—');
  });
});
