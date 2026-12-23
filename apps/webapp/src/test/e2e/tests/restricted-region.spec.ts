import { parseUnits } from 'viem';
import { expect, test } from '../fixtures-parallel';
import { restrictRegion } from '../mock-geo-config';
import { ConvertPage } from '../pages/ConvertPage';
import { EarnMarketplacePage } from '../pages/EarnMarketplacePage';
import { RestrictedRegionPage } from '../pages/RestrictedRegionPage';
import { ShellPage } from '../pages/ShellPage';
import { StakePage } from '../pages/StakePage';
import { asEmptyWallet, balanceOnFork } from '../utils/earnPositions';
import { connectAndVerify } from '../utils/connectAndVerify';
import { expectTransactionSuccess } from '../utils/expectTransactionSuccess';
import { PT_SUSDS_SLUG, pendleMarketPath } from '../utils/pendleE2e';
import { installPendleUiBeforeMaturity } from '../utils/pendleOnChain';
import { SPK_REWARD_CONTRACT } from '../utils/rewardsE2e';
import { getOwnerUrnsCount } from '../utils/stakeOnChain';
import { USDC_RISK_CAPITAL_VAULT, morphoVaultPath } from '../utils/vaultsE2e';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { usdsAddress } from '@/hooks/generated';
import { ROUTES } from '@/lib/routes';

/**
 * A verified US visitor (APP-732): they browse everything and supply to no Earn
 * product, while Stake and Convert stay open. Withdrawing is in
 * restricted-region-withdraw.spec.ts.
 * Contracts: restricted-*.contract.ts
 */

const EARN_PRODUCTS = [
  { name: 'Savings', path: '/earn/savings' },
  { name: 'Rewards', path: `/earn/rewards/${SPK_REWARD_CONTRACT}` },
  { name: 'stUSDS', path: '/earn/stusds' },
  { name: 'Vault', path: morphoVaultPath(USDC_RISK_CAPITAL_VAULT) },
  { name: 'Fixed Yield', path: pendleMarketPath(PT_SUSDS_SLUG) }
];

test.beforeEach(async ({ isolatedPage }) => {
  await restrictRegion(isolatedPage);
});

test.describe('Limited access modal', () => {
  test('shows once: not on the next page, on connecting, or after a reload', async ({ isolatedPage }) => {
    // The mock wallet wipes localStorage when the app boots, a real one doesn't:
    // keep it, so the reload below reads what the dismissal wrote.
    await isolatedPage.addInitScript(() => {
      Storage.prototype.clear = () => {};
    });
    const region = new RestrictedRegionPage(isolatedPage);
    const shell = new ShellPage(isolatedPage);

    await isolatedPage.goto('/earn');
    await region.dismissModal();

    await shell.navLink(ROUTES.CONVERT).click();
    await expect(isolatedPage).toHaveURL(/\/convert(\?|$)/);
    await region.expectModalStaysClosed();

    await connectAndVerify(isolatedPage, { batch: true });
    await expect(isolatedPage.getByTestId('app-loader')).toHaveCount(0, { timeout: 30_000 });
    await region.expectModalStaysClosed();

    await isolatedPage.goto('/earn/savings');
    // This proves the region is known, which is what the modal waits for.
    await expect(region.availability()).toBeVisible({ timeout: 30_000 });
    await region.expectModalStaysClosed();
  });
});

test.describe('Earn', () => {
  test('lists every product together and opens them', async ({ isolatedPage }) => {
    const region = new RestrictedRegionPage(isolatedPage);
    const earn = new EarnMarketplacePage(isolatedPage);
    // Earn leaves out matured markets, and the only live one matures on 27 May 2027.
    await installPendleUiBeforeMaturity(isolatedPage);

    await region.goto('/earn');
    await earn.expectDefaultShell();
    // One table, with restricted products in it.
    await expect(earn.opportunitiesTable()).toHaveCount(1);
    for (const id of ['savings', 'stusds']) await expect(earn.row(id)).toBeVisible();
    for (const kind of ['rewards', 'vault', 'fixed']) await expect(earn.rowsOfKind(kind)).not.toHaveCount(0);

    await earn.row('savings').click();
    await expect(isolatedPage).toHaveURL(/\/earn\/savings(\?|$)/);
    await region.expectNoWallet();
  });
});

test.describe('Product pages without a position', () => {
  for (const { name, path } of EARN_PRODUCTS) {
    test(`${name} asks for a wallet, then is view only`, async ({ isolatedPage }) => {
      const region = new RestrictedRegionPage(isolatedPage);
      await installPendleUiBeforeMaturity(isolatedPage);
      await asEmptyWallet(isolatedPage);

      await region.goto(path);
      await region.expectNoWallet();

      await region.connectFromCard();
      await region.expectViewOnly();
      await region.expectLearnMoreOpensModal();
    });
  }
});

test.describe('Wallet drawer', () => {
  test('a holder sees stablecoins as withdraw only and can still stake', async ({ isolatedPage }) => {
    const region = new RestrictedRegionPage(isolatedPage);
    const shell = new ShellPage(isolatedPage);
    await region.gotoConnected('/convert');
    await shell.openWalletDrawer();

    for (const symbol of ['usds', 'usdc', 'usdt']) {
      await expect(region.drawerUnavailable().getByTestId(`wallet-drawer-asset-${symbol}`)).toBeVisible();
      await expect(shell.drawerCta(symbol)).toHaveCount(0);
    }
    await expect(region.drawerAvailable().getByTestId('wallet-drawer-asset-sky')).toBeVisible();
    await expect(region.drawerUnavailable().getByTestId('withdraw-only-badge')).toBeVisible({
      timeout: 30_000
    });
    await expect(region.drawerUnavailable().getByTestId('view-only-badge')).toHaveCount(0);
    await expect(region.drawerNote()).toBeVisible();

    await region.drawerAvailable().getByTestId('wallet-drawer-asset-sky').hover();
    await shell.drawerCta('sky').click();
    await expect(isolatedPage).toHaveURL(/\/stake(\?|$)/);
  });

  test('a wallet without a position is view only', async ({ isolatedPage }) => {
    const region = new RestrictedRegionPage(isolatedPage);
    const shell = new ShellPage(isolatedPage);
    await asEmptyWallet(isolatedPage);
    await region.gotoConnected('/convert');
    await shell.openWalletDrawer();

    await expect(region.drawerUnavailable().getByTestId('view-only-badge')).toBeVisible({ timeout: 30_000 });
    await expect(region.drawerUnavailable().getByTestId('withdraw-only-badge')).toHaveCount(0);
    await expect(region.drawerNote()).toBeVisible();
  });
});

test.describe('Portfolio without a position', () => {
  test('shows the view-only banner', async ({ isolatedPage }) => {
    const region = new RestrictedRegionPage(isolatedPage);
    const shell = new ShellPage(isolatedPage);
    await asEmptyWallet(isolatedPage);
    // The first connect sends a wallet without a position from Portfolio to Earn.
    await region.gotoConnected('/convert');
    await shell.navLink(ROUTES.PORTFOLIO).click();

    await expect(region.viewOnlyBanner()).toBeVisible({ timeout: 30_000 });
    await expect(region.withdrawOnlyBanner()).toHaveCount(0);
  });
});

test.describe('Open products', () => {
  test('Stake still opens a position', async ({ isolatedPage, testAccount }) => {
    const region = new RestrictedRegionPage(isolatedPage);
    const urnsBefore = await getOwnerUrnsCount(testAccount);

    await region.gotoConnected('/stake');
    await new StakePage(isolatedPage).openPosition({ sky: '1000000' });

    await expect.poll(() => getOwnerUrnsCount(testAccount)).toBe(urnsBefore + 1n);
  });

  test('Convert still converts', async ({ isolatedPage, testAccount }) => {
    const region = new RestrictedRegionPage(isolatedPage);
    const convert = new ConvertPage(isolatedPage);
    const usds = usdsAddress[TENDERLY_CHAIN_ID];
    const before = await balanceOnFork(usds, testAccount);

    await region.gotoConnected('/convert');
    await convert.expectBalancesLoaded();
    await convert.fillFromAmount('10');
    await convert.reviewAndConfirm();
    await expectTransactionSuccess(isolatedPage);

    await expect.poll(() => balanceOnFork(usds, testAccount)).toBe(before + parseUnits('10', 18));
  });
});
