import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RewardContract } from '@/hooks';
import type { ProductAccess } from './hooks/useProductAccess';
import type { ModuleId } from './types';

i18n.load('en', {});
i18n.activate('en');

// The rewards, stUSDS and vault pages' wiring. Savings and Pendle cover theirs
// in their own page suites.
const h = vi.hoisted(() => ({
  access: 'full' as ProductAccess,
  asked: undefined as { module: ModuleId; hasPosition: boolean | undefined } | undefined,
  staked: undefined as bigint | undefined,
  earned: 0n as bigint | undefined,
  stUsds: undefined as { userSuppliedUsds: bigint } | undefined,
  holdsVault: undefined as boolean | undefined
}));

vi.mock('./hooks/usePositionAccess', () => ({
  usePositionAccess: (module: ModuleId, hasPosition: boolean | undefined) => {
    h.asked = { module, hasPosition };
    return h.access;
  }
}));
vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return { ...actual, useChainId: () => 1, useChains: () => [{ id: 1 }], useConnection: () => ({}) };
});
vi.mock('@/hooks', async importOriginal => {
  const actual = await importOriginal<typeof import('@/hooks')>();
  const empty = () => ({ data: undefined, isLoading: false, error: null });
  const hooks = Object.keys(actual).filter(name => /^use[A-Z]/.test(name));
  return {
    ...actual,
    ...Object.fromEntries(hooks.map(name => [name, empty])),
    useProductNetworks: () => [1],
    useRewardsSuppliedBalance: () => ({ data: h.staked }),
    useRewardsRewardsBalance: () => ({ data: h.earned }),
    useStUsdsData: () => ({ data: h.stUsds }),
    useErc4626VaultData: () => ({ hasPosition: h.holdsVault })
  };
});
vi.mock('@/components/product/ProductDetailTemplate', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/product/ProductDetailTemplate')>();
  return {
    ...actual,
    ProductDetailTemplate: ({ titleBadges, position }: { titleBadges: ReactNode; position: ReactNode }) => (
      <>
        {titleBadges}
        {position}
      </>
    )
  };
});
const card = vi.hoisted(() => ({ access }: { access: string }) => (
  <div data-testid="card" data-access={access} />
));
vi.mock('@/modules/rewards/components/RewardsPositionCard', () => ({ RewardsPositionCard: card }));
vi.mock('@/modules/stusds/components/StUsdsPositionCard', () => ({ StUsdsPositionCard: card }));
vi.mock('@/modules/morpho/components/VaultPositionCard', () => ({ VaultPositionCard: card }));

import { MORPHO_VAULTS } from '@/hooks/morpho/constants';
import { VaultProductDetail } from '@/modules/morpho/components/VaultProductDetail';
import { RewardsProductDetail } from '@/modules/rewards/components/RewardsProductDetail';
import { StUsdsProductDetail } from '@/modules/stusds/components/StUsdsProductDetail';

const FARM = {
  contractAddress: '0x173e314C7635B45322cd8Cb14f44b312e079F3af',
  chainId: 1,
  name: 'With: USDS Get: SPK',
  supplyToken: { symbol: 'USDS', name: 'USDS', address: {} },
  rewardToken: { symbol: 'SPK', name: 'SPK', address: {} }
} as unknown as RewardContract;
const VAULT = MORPHO_VAULTS[0];

const PAGES: [ModuleId, () => ReactNode, (assets: bigint) => void][] = [
  ['rewards', () => <RewardsProductDetail contract={FARM} />, assets => (h.staked = assets)],
  ['expert', () => <StUsdsProductDetail />, assets => (h.stUsds = { userSuppliedUsds: assets })],
  [
    'vaults',
    () => <VaultProductDetail vault={VAULT} vaultAddress={VAULT.vaultAddress[1]} />,
    assets => (h.holdsVault = assets > 0n)
  ]
];

describe.each(PAGES)('%s product page', (module, page, setPosition) => {
  beforeEach(() => {
    h.access = 'full';
    h.staked = undefined;
    h.earned = 0n;
    h.stUsds = undefined;
    h.holdsVault = undefined;
  });
  afterEach(cleanup);

  const renderPage = () => render(<I18nProvider i18n={i18n}>{page()}</I18nProvider>);

  it.each(['withdraw-only', 'view-only'] as const)('badges the title and tells the card when %s', access => {
    h.access = access;
    renderPage();

    expect(screen.getByTestId(`${access}-badge`)).toBeTruthy();
    expect(screen.getByTestId('card').dataset.access).toBe(access);
  });

  it.each(['full', 'loading', 'connect-wallet'] as const)('shows no badge when %s', access => {
    h.access = access;
    renderPage();

    expect(screen.queryByTestId('withdraw-only-badge')).toBeNull();
    expect(screen.queryByTestId('view-only-badge')).toBeNull();
  });

  it('reports the position only once it is read', () => {
    renderPage();
    expect(h.asked).toEqual({ module, hasPosition: undefined });

    for (const [assets, hasPosition] of [
      [0n, false],
      [1n, true]
    ] as const) {
      setPosition(assets);
      renderPage();
      expect(h.asked).toEqual({ module, hasPosition });
    }
  });
});

// A full withdrawal leaves the accrued rewards in the farm, still claimable.
describe('rewards product page with rewards left to claim', () => {
  afterEach(() => {
    cleanup();
    h.staked = undefined;
    h.earned = 0n;
  });

  it.each([
    ['nothing supplied, rewards to claim', 0n, 1n, true],
    ['nothing supplied or to claim', 0n, 0n, false],
    ['supplied, rewards read unknown', 1n, undefined, true],
    // Unknown is never "no position": the page waits instead of saying "View only".
    ['nothing supplied, rewards read unknown', 0n, undefined, undefined],
    ['supplied read unknown, nothing to claim', undefined, 0n, undefined]
  ] as const)('%s', (_name, staked, earned, hasPosition) => {
    h.staked = staked;
    h.earned = earned;
    render(
      <I18nProvider i18n={i18n}>
        <RewardsProductDetail contract={FARM} />
      </I18nProvider>
    );
    expect(h.asked).toEqual({ module: 'rewards', hasPosition });
  });
});
