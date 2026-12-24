import { fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider
} from '@tanstack/react-router';
import { I18nWidgetProvider } from '@/modules/ui/context/I18nWidgetProvider';
import { EARN_OPPORTUNITIES_HASH } from '@/lib/routes';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import {
  clearLimitedAccessInfoRequest,
  useLimitedAccessInfoRequested
} from '@/modules/geo-config/limitedAccessInfo';
import type { ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';
import type { WalletDrawerAsset } from './useWalletDrawerAssets';

const mocks = vi.hoisted(() => ({
  assets: [] as unknown[],
  earnAccess: 'full' as ProductAccess | undefined,
  hasUnlistedPosition: false,
  countryCode: 'US',
  isLoading: false
}));

vi.mock('./useWalletDrawerAssets', () => ({
  useWalletDrawerAssets: () => ({
    assets: mocks.assets,
    earnAccess: mocks.earnAccess,
    hasUnlistedPosition: mocks.hasUnlistedPosition,
    isLoading: mocks.isLoading,
    totalUsd: 0
  })
}));

vi.mock('@/modules/geo-config/hooks/useGeoConfig', () => ({
  useGeoConfig: () => ({
    config: { countryCode: mocks.countryCode },
    isRegionVerified: mocks.countryCode !== 'XX'
  })
}));

vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));

const { WalletDrawerAssets } = await import('./WalletDrawerAssets');

const asset = (symbol: string, over: Partial<WalletDrawerAsset> = {}): WalletDrawerAsset => ({
  symbol,
  name: symbol,
  amount: 1,
  amountUsd: 1,
  bestRate: 0.05,
  multipleVenues: false,
  canEarn: true,
  isRestricted: false,
  ...over
});

const drawer = { isOpen: true, onOpenChange: vi.fn() };

function renderAssets() {
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    // In the drawer, as in the app: the note's "Learn more" closes it.
    component: () => (
      <Sheet open={drawer.isOpen} onOpenChange={drawer.onOpenChange}>
        <SheetContent aria-describedby={undefined}>
          <SheetTitle>Account</SheetTitle>
          <WalletDrawerAssets />
        </SheetContent>
      </Sheet>
    )
  });
  const earnRoute = createRoute({ getParentRoute: () => rootRoute, path: '/earn', component: () => null });
  const stakeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/stake',
    component: () => null
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([homeRoute, earnRoute, stakeRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    parseSearch: searchStr => Object.fromEntries(new URLSearchParams(searchStr)),
    stringifySearch: search => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(search)) {
        if (value !== undefined && value !== null) params.set(key, String(value));
      }
      const str = params.toString();
      return str ? `?${str}` : '';
    }
  });
  render(
    <I18nWidgetProvider locale="en">
      <RouterProvider router={router as never} />
    </I18nWidgetProvider>
  );
  return router;
}

beforeEach(() => {
  drawer.onOpenChange.mockClear();
  clearLimitedAccessInfoRequest();
  mocks.assets = [];
  mocks.earnAccess = 'full';
  mocks.hasUnlistedPosition = false;
  mocks.countryCode = 'US';
  mocks.isLoading = false;
});

describe('WalletDrawerAssets earn actions', () => {
  it('shows the rate badge and CTA for an asset with an available venue', async () => {
    mocks.assets = [asset('USDC', { multipleVenues: true })];
    renderAssets();
    const row = await screen.findByTestId('wallet-drawer-asset-usdc');
    expect(row.textContent).toContain('up to 5.00%');
    expect(screen.getByTestId('wallet-drawer-earn-usdc')).toBeTruthy();
  });

  it('renders a plain balance row when the region leaves the token nowhere to earn', async () => {
    mocks.assets = [asset('USDT', { bestRate: undefined, canEarn: false })];
    renderAssets();
    const row = await screen.findByTestId('wallet-drawer-asset-usdt');
    expect(row.textContent).not.toContain('%');
    expect(screen.queryByTestId('wallet-drawer-earn-usdt')).toBeNull();
  });

  it('deep-links a stablecoin CTA to the filtered Earn table at its anchor', async () => {
    mocks.assets = [asset('USDC')];
    const router = renderAssets();
    fireEvent.click(await screen.findByTestId('wallet-drawer-earn-usdc'));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/earn'));
    expect(router.state.location.search).toMatchObject({ token: 'USDC' });
    expect(router.state.location.hash).toBe(EARN_OPPORTUNITIES_HASH);
  });

  it('routes the SKY CTA to Stake instead', async () => {
    mocks.assets = [asset('SKY')];
    const router = renderAssets();
    fireEvent.click(await screen.findByTestId('wallet-drawer-earn-sky'));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/stake'));
    expect(router.state.location.hash).toBe('');
  });
});

describe('WalletDrawerAssets in a restricted region (APP-736)', () => {
  const restrictedCoin = (symbol: string) =>
    asset(symbol, { bestRate: undefined, canEarn: false, isRestricted: true });

  beforeEach(() => {
    mocks.assets = [restrictedCoin('USDS'), restrictedCoin('USDC'), asset('SKY'), restrictedCoin('USDT')];
    mocks.earnAccess = 'view-only';
  });

  const note = () => screen.queryByTestId('earn-access-note')?.textContent;

  it('keeps SKY available and lists the stablecoins as not available, with no rate or CTA', async () => {
    renderAssets();
    const available = await screen.findByTestId('wallet-drawer-available');
    const unavailable = screen.getByTestId('wallet-drawer-unavailable');

    expect(available.querySelectorAll('[data-testid^="wallet-drawer-asset-"]')).toHaveLength(1);
    expect(within(available).getByTestId('wallet-drawer-asset-sky')).toBeTruthy();
    for (const symbol of ['usds', 'usdc', 'usdt']) {
      expect(within(unavailable).getByTestId(`wallet-drawer-asset-${symbol}`).textContent).not.toContain('%');
      expect(screen.queryByTestId(`wallet-drawer-earn-${symbol}`)).toBeNull();
    }
  });

  it('still links SKY to Stake', async () => {
    const router = renderAssets();
    const cta = await screen.findByTestId('wallet-drawer-earn-sky');
    expect(cta.textContent).toBe('Stake SKY');
    fireEvent.click(cta);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/stake'));
  });

  it('shows View only and its note to a wallet without a position', async () => {
    renderAssets();
    expect(await screen.findByTestId('view-only-badge')).toBeTruthy();
    expect(screen.queryByTestId('withdraw-only-badge')).toBeNull();
    expect(note()).toContain('your jurisdiction (identified as US)');
    expect(note()).toContain(
      'You can still view your balances, stake SKY and convert or bridge your tokens.'
    );
  });

  // The modal doesn't stack on the drawer: the drawer closes, then it opens.
  it('closes the drawer and asks for the limited access modal from Learn more', async () => {
    renderAssets();
    await screen.findByTestId('earn-access-note');
    expect(screen.queryByRole('link', { name: 'Learn more' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Learn more' }));
    expect(drawer.onOpenChange).toHaveBeenCalledWith(false);
    expect(renderHook(() => useLimitedAccessInfoRequested()).result.current).toBe(true);
  });

  it('shows Withdraw only and its note to a holder', async () => {
    mocks.earnAccess = 'withdraw-only';
    renderAssets();
    expect(await screen.findByTestId('withdraw-only-badge')).toBeTruthy();
    expect(screen.queryByTestId('view-only-badge')).toBeNull();
    expect(note()).toContain(
      'You can still withdraw from your existing positions in Portfolio and stake SKY.'
    );
  });

  it('does not send a holder to Portfolio for a position it has no card for', async () => {
    mocks.earnAccess = 'withdraw-only';
    mocks.hasUnlistedPosition = true;
    renderAssets();
    expect(await screen.findByTestId('withdraw-only-badge')).toBeTruthy();
    expect(note()).toContain('You can still withdraw from any position you hold and stake SKY.');
    expect(note()).not.toContain('Portfolio');
  });

  it.each([
    [
      'withdraw-only',
      false,
      'You can still withdraw from your existing positions in Portfolio and stake SKY.'
    ],
    ['withdraw-only', true, 'You can still withdraw from any position you hold and stake SKY.'],
    ['view-only', false, 'You can still view your balances, stake SKY and convert or bridge your tokens.'],
    [undefined, false, 'You can still withdraw from any position you hold and stake SKY.']
  ] as const)(
    'says the region could not be verified (%s, unlisted position: %s)',
    async (access, hasUnlistedPosition, whatIsLeft) => {
      mocks.countryCode = 'XX';
      mocks.earnAccess = access;
      mocks.hasUnlistedPosition = hasUnlistedPosition;
      renderAssets();
      await screen.findByTestId('wallet-drawer-unavailable');
      expect(note()).toBe(
        `We couldn't verify your region, so Earn products are unavailable. ${whatIsLeft} Learn more`
      );
    }
  );

  it('shows neither badge nor note while the positions are loading', async () => {
    mocks.earnAccess = 'loading';
    renderAssets();
    await screen.findByTestId('wallet-drawer-unavailable');
    expect(screen.queryByTestId('view-only-badge')).toBeNull();
    expect(screen.queryByTestId('withdraw-only-badge')).toBeNull();
    expect(note()).toBeUndefined();
  });

  it('claims neither state when a position could not be read', async () => {
    mocks.earnAccess = undefined;
    renderAssets();
    await screen.findByTestId('wallet-drawer-unavailable');
    expect(screen.queryByTestId('view-only-badge')).toBeNull();
    expect(screen.queryByTestId('withdraw-only-badge')).toBeNull();
    expect(note()).toContain('You can still withdraw from any position you hold');
  });

  it('keeps the plain list where nothing is restricted', async () => {
    mocks.assets = [asset('USDS'), asset('SKY')];
    mocks.earnAccess = 'full';
    renderAssets();
    await screen.findByTestId('wallet-drawer-assets');
    expect(screen.queryByTestId('wallet-drawer-available')).toBeNull();
    expect(screen.queryByTestId('wallet-drawer-unavailable')).toBeNull();
    expect(note()).toBeUndefined();
    expect(screen.getByTestId('wallet-drawer-earn-sky').textContent).toBe('Put SKY to work');
  });
});
