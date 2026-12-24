import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RewardContract } from '@/hooks';

i18n.load('en', {});
i18n.activate('en');

const USER = '0xc12f7C1F2DCE119e2d0b77D65eC479Bfc32b0327' as const;
const SPK_FARM = '0x173e314C7635B45322cd8Cb14f44b312e079F3af' as const;
// The deprecated farm: `isDeprecatedRewardContract` (unmocked) matches on it.
const SKY_FARM = '0x0650CAF159C5A49f711e8169D4336ECB9b950275' as const;
const WAD = 10n ** 18n;

import { POSITION_RETRY_MS } from '@/components/product/PositionCardSkeleton';
const h = vi.hoisted(() => ({
  connected: true,
  connect: vi.fn(),
  staked: 0n as bigint | undefined,
  stakedError: null as Error | null,
  earned: 0n as bigint | undefined,
  earnedError: null as Error | null,
  regionLoading: false,
  refetchStaked: vi.fn(),
  refetchEarned: vi.fn(),
  openClaim: vi.fn(),
  openSupply: vi.fn()
}));

vi.mock('@/modules/geo-config/hooks/useJurisdictionLabel', () => ({
  useJurisdictionLabel: () => 'your jurisdiction'
}));
vi.mock('@/modules/geo-config/hooks/useGeoConfig', () => ({
  useGeoConfig: () => ({ isLoading: h.regionLoading })
}));

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return { ...actual, useConnection: () => ({ address: USER, isConnected: h.connected }) };
});

vi.mock('@/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks')>();
  return {
    ...actual,
    getTokenDecimals: () => 18,
    useRewardsSuppliedBalance: () => ({ data: h.staked, error: h.stakedError, mutate: h.refetchStaked }),
    useRewardsRewardsBalance: () => ({ data: h.earned, error: h.earnedError, mutate: h.refetchEarned }),
    useUserRewardsBalance: () => ({ data: undefined }),
    useTokenBalance: () => ({ data: { value: 0n } })
  };
});

vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));
vi.mock('@/components/product/RateInfo', () => ({ RateInfo: () => null }));
vi.mock('@/modules/ui/hooks/useCustomConnectModal', () => ({ useCustomConnectModal: () => h.connect }));

vi.mock('@/modules/ui/context/ConnectThenActContext', () => ({
  useConnectThenAct: (action: () => void) => action
}));
vi.mock('../hooks/useRewardsModal', () => ({
  useRewardsModal: () => ({ openSupply: h.openSupply, openWithdraw: () => {} })
}));
vi.mock('@/modules/claim', async importOriginal => {
  const actual = await importOriginal<typeof import('@/modules/claim')>();
  return { ...actual, useClaimRewardsModal: () => ({ openClaim: h.openClaim }) };
});
// "Accrued to date" is not under test: skip the aggregator and hand the stat
// the "no source" slice.
vi.mock('@/modules/portfolio/hooks/useWalletEarnings', () => ({ useWalletEarnings: () => undefined }));
vi.mock('@/modules/portfolio/earnings/earningsForPosition', () => ({ earningsForPosition: () => null }));

import { RewardsPositionCard } from './RewardsPositionCard';
import type { ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';

const farm = (contractAddress: `0x${string}`, rewardSymbol: string) =>
  ({
    contractAddress,
    chainId: 1,
    name: `With: USDS Get: ${rewardSymbol}`,
    supplyToken: {
      symbol: 'USDS',
      name: 'USDS',
      address: { 1: '0xdC035D45d973E3EC169d2276DDab16f1e407384F' }
    },
    rewardToken: { symbol: rewardSymbol, name: rewardSymbol, address: {} }
  }) as unknown as RewardContract;

const renderCard = (contract: RewardContract, isPointsFarm = false, access: ProductAccess = 'full') =>
  render(
    <I18nProvider i18n={i18n}>
      <RewardsPositionCard contract={contract} isPointsFarm={isPointsFarm} rate={0.05} access={access} />
    </I18nProvider>
  );

describe('RewardsPositionCard with nothing staked (APP-689)', () => {
  beforeEach(() => {
    h.staked = 0n;
    h.earned = 0n;
    h.openClaim.mockClear();
    h.openSupply.mockClear();
  });
  afterEach(cleanup);

  it('offers Claim next to Supply when a full withdrawal left rewards behind', () => {
    h.earned = WAD / 4n;
    renderCard(farm(SPK_FARM, 'SPK'));

    expect(screen.getByTestId('rewards-supply-card')).toBeTruthy();
    expect(screen.getByTestId('rewards-supply-claimable').textContent).toBe('0.25');
    expect(screen.getByTestId('rewards-supply-cta')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-deprecated')).toBeNull();

    fireEvent.click(screen.getByTestId('rewards-supply-claim'));
    expect(h.openClaim).toHaveBeenCalledWith({ kind: 'reward-contract', address: SPK_FARM });
  });

  it('offers Claim and the deprecation notice, but no Supply, on the deprecated SKY farm', () => {
    h.earned = 13n * WAD;
    renderCard(farm(SKY_FARM, 'SKY'));

    expect(screen.getByTestId('rewards-supply-claimable').textContent).toBe('13.00');
    expect(screen.getByTestId('rewards-supply-deprecated')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-cta')).toBeNull();

    fireEvent.click(screen.getByTestId('rewards-supply-claim'));
    expect(h.openClaim).toHaveBeenCalledWith({ kind: 'reward-contract', address: SKY_FARM });
  });

  it('keeps the plain supply pitch when nothing was earned', () => {
    renderCard(farm(SPK_FARM, 'SPK'));

    expect(screen.getByTestId('rewards-supply-cta')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-claim')).toBeNull();
    expect(screen.queryByTestId('rewards-supply-claimable')).toBeNull();
  });

  it('keeps the notice, with no Claim, on the deprecated farm when nothing was earned', () => {
    renderCard(farm(SKY_FARM, 'SKY'));

    expect(screen.getByTestId('rewards-supply-card')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-claim')).toBeNull();
    expect(screen.getByTestId('rewards-supply-deprecated')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-cta')).toBeNull();
  });

  it('never shows Claim on the points farm, whose on-chain earned stays zero', () => {
    renderCard(farm('0x10ab606B067C9C461d8893c47C7512472E19e2Ce', 'CLE'), true);

    expect(screen.getByTestId('rewards-supply-cta')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-claim')).toBeNull();
  });

  it('holds the supply pitch while the earned read is still in flight', () => {
    h.earned = undefined;
    renderCard(farm(SPK_FARM, 'SPK'));

    expect(screen.queryByTestId('rewards-supply-claim')).toBeNull();
  });
});

describe('RewardsPositionCard with a position', () => {
  afterEach(cleanup);

  it('keeps Claim on the position card', () => {
    h.staked = 1000n * WAD;
    h.earned = WAD / 4n;
    renderCard(farm(SPK_FARM, 'SPK'));

    expect(screen.getByTestId('rewards-position-card')).toBeTruthy();
    expect(screen.getByTestId('rewards-position-claim')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-card')).toBeNull();
  });
});

describe('RewardsPositionCard in a restricted region', () => {
  beforeEach(() => {
    h.staked = 0n;
    h.earned = 0n;
    h.openClaim.mockClear();
  });
  afterEach(cleanup);

  it('keeps Claim and Withdraw, without Supply, on a position', () => {
    h.staked = 1000n * WAD;
    h.earned = WAD / 4n;
    renderCard(farm(SPK_FARM, 'SPK'), false, 'withdraw-only');

    expect(screen.queryByTestId('rewards-position-supply')).toBeNull();
    expect(screen.getByTestId('rewards-position-withdraw')).toBeTruthy();
    expect(screen.getByTestId('withdraw-only-note').textContent).toContain(
      "Supplying isn't available in your jurisdiction."
    );
    fireEvent.click(screen.getByTestId('rewards-position-claim'));
    expect(h.openClaim).toHaveBeenCalledWith({ kind: 'reward-contract', address: SPK_FARM });
  });

  it('asks for a wallet instead of calling a disconnected user view only', () => {
    h.connected = false;
    renderCard(farm(SPK_FARM, 'SPK'), false, 'connect-wallet');
    h.connected = true;

    expect(screen.getByTestId('product-availability')).toBeTruthy();
    expect(screen.queryByTestId('restriction-learn-more')).toBeNull();
    expect(screen.queryByTestId('rewards-supply-cta')).toBeNull();
    fireEvent.click(screen.getByTestId('restriction-connect-wallet'));
    expect(h.connect).toHaveBeenCalledTimes(1);
  });

  it('is view only without a position', () => {
    renderCard(farm(SPK_FARM, 'SPK'), false, 'view-only');

    expect(screen.getByTestId('product-availability').textContent).toBe('Not available in your jurisdiction');
    expect(screen.getByTestId('restriction-learn-more')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-cta')).toBeNull();
  });

  it('keeps Claim on the view-only card when a full withdrawal left rewards behind', () => {
    h.earned = WAD / 4n;
    renderCard(farm(SPK_FARM, 'SPK'), false, 'view-only');

    expect(screen.queryByTestId('rewards-supply-cta')).toBeNull();
    fireEvent.click(screen.getByTestId('rewards-supply-claim'));
    expect(h.openClaim).toHaveBeenCalledWith({ kind: 'reward-contract', address: SPK_FARM });
  });

  // The page calls this wallet withdraw only: rewards left to claim count as a
  // position. The card still has nothing to withdraw and no Supply to offer.
  it('offers Claim, and no Supply, to a wallet with only rewards left to claim', () => {
    h.earned = WAD / 4n;
    renderCard(farm(SPK_FARM, 'SPK'), false, 'withdraw-only');

    expect(screen.getByTestId('rewards-supply-card')).toBeTruthy();
    expect(screen.getByTestId('product-availability')).toBeTruthy();
    expect(screen.queryByTestId('rewards-supply-cta')).toBeNull();
    expect(screen.queryByText('Idle balance')).toBeNull();
    expect(screen.getByTestId('rewards-supply-claimable').textContent).toBe('0.25');
    fireEvent.click(screen.getByTestId('rewards-supply-claim'));
    expect(h.openClaim).toHaveBeenCalledWith({ kind: 'reward-contract', address: SPK_FARM });
  });

  it('drops the notice that points a deprecated farm at the others', () => {
    renderCard(farm(SKY_FARM, 'SKY'), false, 'view-only');

    expect(screen.queryByTestId('rewards-supply-deprecated')).toBeNull();
    expect(screen.getByTestId('product-availability')).toBeTruthy();
  });

  it('shows neither card until the state is known', () => {
    h.staked = 1000n * WAD;
    renderCard(farm(SPK_FARM, 'SPK'), false, 'loading');

    expect(screen.queryByTestId('rewards-position-card')).toBeNull();
    expect(screen.queryByTestId('rewards-supply-card')).toBeNull();
  });
});

describe('RewardsPositionCard when the staked balance read fails', () => {
  afterEach(() => {
    cleanup();
    h.stakedError = null;
  });

  it.each(['loading', 'full'] as const)('shows the error card, not an endless skeleton (%s)', access => {
    h.staked = undefined;
    h.stakedError = new Error('read failed');
    renderCard(farm(SPK_FARM, 'SPK'), false, access);

    expect(screen.getByTestId('rewards-position-card-error')).toBeTruthy();
    expect(screen.queryByTestId('rewards-position-card-skeleton')).toBeNull();
  });

  // The reads' own retries are spent by now; the card asks again by itself.
  it('retries the failed read while the error card shows', () => {
    vi.useFakeTimers();
    h.refetchStaked.mockClear();
    h.refetchEarned.mockClear();
    h.staked = undefined;
    h.stakedError = new Error('read failed');
    renderCard(farm(SPK_FARM, 'SPK'), false, 'full');
    expect(h.refetchStaked).not.toHaveBeenCalled();

    vi.advanceTimersByTime(POSITION_RETRY_MS);
    expect(h.refetchStaked).toHaveBeenCalledTimes(1);
    expect(h.refetchEarned).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('keeps the position when only a refetch failed', () => {
    h.staked = 1000n * WAD;
    h.stakedError = new Error('read failed');
    renderCard(farm(SPK_FARM, 'SPK'), false, 'withdraw-only');

    expect(screen.getByTestId('rewards-position-withdraw')).toBeTruthy();
  });
});

describe('RewardsPositionCard when the rewards read fails', () => {
  beforeEach(() => {
    h.staked = 0n;
    h.earned = undefined;
    h.earnedError = new Error('read failed');
  });
  afterEach(() => {
    cleanup();
    h.earned = 0n;
    h.earnedError = null;
    h.regionLoading = false;
  });

  // The page can't tell view only from withdraw only, and stays `loading`.
  it('shows the error card in a restricted region, not an endless skeleton', () => {
    renderCard(farm(SPK_FARM, 'SPK'), false, 'loading');

    expect(screen.getByTestId('rewards-position-card-error')).toBeTruthy();
    expect(screen.queryByTestId('rewards-position-card-skeleton')).toBeNull();
  });

  // The reads' own retries are spent by now; the card asks again by itself.
  it('retries the failed read while the error card shows', () => {
    vi.useFakeTimers();
    h.refetchEarned.mockClear();
    h.refetchStaked.mockClear();

    renderCard(farm(SPK_FARM, 'SPK'), false, 'loading');
    expect(h.refetchEarned).not.toHaveBeenCalled();

    vi.advanceTimersByTime(POSITION_RETRY_MS);
    expect(h.refetchEarned).toHaveBeenCalledTimes(1);
    expect(h.refetchStaked).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('keeps the skeleton while the region itself is still loading', () => {
    h.regionLoading = true;
    renderCard(farm(SPK_FARM, 'SPK'), false, 'loading');

    expect(screen.getByTestId('rewards-position-card-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('rewards-position-card-error')).toBeNull();
  });

  it('leaves an unrestricted region with its supply card', () => {
    renderCard(farm(SPK_FARM, 'SPK'), false, 'full');

    expect(screen.getByTestId('rewards-supply-cta')).toBeTruthy();
    expect(screen.queryByTestId('rewards-position-card-error')).toBeNull();
  });
});
