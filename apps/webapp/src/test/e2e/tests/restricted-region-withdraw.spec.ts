import { parseUnits } from 'viem';
import { expect, test } from '../fixtures-parallel';
import { restrictRegion } from '../mock-geo-config';
import { PendleProductPage } from '../pages/PendleProductPage';
import { RestrictedRegionPage } from '../pages/RestrictedRegionPage';
import { RewardsProductPage } from '../pages/RewardsProductPage';
import { SavingsProductPage } from '../pages/SavingsProductPage';
import { StUsdsProductPage } from '../pages/StUsdsProductPage';
import { VaultProductPage } from '../pages/VaultProductPage';
import {
  STUSDS,
  balanceOnFork,
  seedRewardsPosition,
  seedStUsdsPosition,
  seedVaultPosition
} from '../utils/earnPositions';
import { PT_SUSDS_PT_TOKEN, PT_SUSDS_SLUG, pendleMarketPath } from '../utils/pendleE2e';
import {
  cheatMintPtSusds,
  extendPtSusdsExpiry,
  installPendleUiBeforeMaturity,
  quotePtSusdsWithdrawalsFromFork
} from '../utils/pendleOnChain';
import { SPK_REWARD_CONTRACT } from '../utils/rewardsE2e';
import { USDC_RISK_CAPITAL_VAULT, mockVaultLiquidity, morphoVaultPath } from '../utils/vaultsE2e';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { sUsdsAddress, usdsAddress } from '@/hooks/generated';

/**
 * Leaving a position from a restricted region (APP-732): Supply is gone, and a
 * withdrawal still completes. Every withdrawal is checked on-chain, since the
 * mock wallet reports success optimistically.
 * Contract: restricted-product, restricted-portfolio, pendle-withdraw-flow
 */

const SUSDS = sUsdsAddress[TENDERLY_CHAIN_ID];
const USDS = usdsAddress[TENDERLY_CHAIN_ID];

test.beforeEach(async ({ isolatedPage }) => {
  await restrictRegion(isolatedPage);
});

test('Savings: withdraw only, and a withdrawal completes', async ({ isolatedPage, testAccount }) => {
  const region = new RestrictedRegionPage(isolatedPage);
  const savings = new SavingsProductPage(isolatedPage);
  const before = await balanceOnFork(SUSDS, testAccount);

  await region.gotoConnected('/earn/savings');
  await region.expectWithdrawOnly();
  await savings.openWithdrawModal();
  await savings.fillAmount('10');
  await savings.reviewAndConfirm();

  await expect.poll(() => balanceOnFork(SUSDS, testAccount)).toBeLessThan(before);
  await region.expectWithdrawOnly();
});

test('Savings: a holder who connects from the card finds a withdraw-only position', async ({
  isolatedPage
}) => {
  const region = new RestrictedRegionPage(isolatedPage);

  await region.goto('/earn/savings');
  await region.expectNoWallet();
  await region.connectFromCard();
  await region.expectWithdrawOnly();
});

test('Rewards: withdraw only, and a withdrawal completes', async ({ isolatedPage, testAccount }) => {
  const region = new RestrictedRegionPage(isolatedPage);
  const rewards = new RewardsProductPage(isolatedPage);
  await seedRewardsPosition(testAccount, '10');
  const before = await balanceOnFork(SPK_REWARD_CONTRACT, testAccount);

  await region.gotoConnected(`/earn/rewards/${SPK_REWARD_CONTRACT}`);
  await region.expectWithdrawOnly();
  await rewards.openWithdrawModal();
  await rewards.fillAmount('4');
  await rewards.reviewAndConfirm();

  await expect.poll(() => balanceOnFork(SPK_REWARD_CONTRACT, testAccount)).toBe(before - parseUnits('4', 18));
});

test('Vault: withdraw only, and a withdrawal completes', async ({ isolatedPage, testAccount }) => {
  const region = new RestrictedRegionPage(isolatedPage);
  const vault = new VaultProductPage(isolatedPage);
  await mockVaultLiquidity(isolatedPage);
  await seedVaultPosition(testAccount, '10');
  const before = await balanceOnFork(USDC_RISK_CAPITAL_VAULT, testAccount);

  await region.gotoConnected(morphoVaultPath(USDC_RISK_CAPITAL_VAULT));
  await region.expectWithdrawOnly();
  await vault.openWithdrawModal('USDC Risk Capital');
  await vault.fillAmount('4');
  await vault.reviewAndConfirm();

  await expect.poll(() => balanceOnFork(USDC_RISK_CAPITAL_VAULT, testAccount)).toBeLessThan(before);
});

test('stUSDS: withdraw only, and a withdrawal completes', async ({ isolatedPage, testAccount }) => {
  const region = new RestrictedRegionPage(isolatedPage);
  const stusds = new StUsdsProductPage(isolatedPage);
  await seedStUsdsPosition(testAccount, '10');
  const before = await balanceOnFork(STUSDS, testAccount);

  await region.gotoConnected('/earn/stusds');
  await region.expectWithdrawOnly();
  await stusds.openWithdrawModal();
  await stusds.fillAmount('4');
  await stusds.reviewAndConfirm();

  await expect.poll(() => balanceOnFork(STUSDS, testAccount)).toBeLessThan(before);
});

test('Fixed Yield: withdraw only, and an early withdrawal completes', async ({
  isolatedPage,
  testAccount
}) => {
  const region = new RestrictedRegionPage(isolatedPage);
  const pendle = new PendleProductPage(isolatedPage);
  await installPendleUiBeforeMaturity(isolatedPage);
  await extendPtSusdsExpiry();
  await cheatMintPtSusds(testAccount, '100');
  await quotePtSusdsWithdrawalsFromFork(isolatedPage, testAccount);
  const usdsBefore = await balanceOnFork(USDS, testAccount);

  await region.gotoConnected(pendleMarketPath(PT_SUSDS_SLUG));
  await region.expectWithdrawOnly();
  await pendle.openWithdrawModal();
  await pendle.amountInput().fill('40');
  await pendle.reviewAndConfirm();

  await expect.poll(() => balanceOnFork(PT_SUSDS_PT_TOKEN, testAccount)).toBe(parseUnits('60', 18));
  expect(await balanceOnFork(USDS, testAccount)).toBeGreaterThan(usdsBefore);
});

test('Portfolio: withdraw-only banner, and a withdrawal from a card completes', async ({
  isolatedPage,
  testAccount
}) => {
  const region = new RestrictedRegionPage(isolatedPage);
  const savings = new SavingsProductPage(isolatedPage);
  const before = await balanceOnFork(SUSDS, testAccount);

  await region.gotoConnected('/portfolio');
  await expect(region.withdrawOnlyBanner()).toBeVisible({ timeout: 60_000 });
  await expect(region.viewOnlyBanner()).toHaveCount(0);
  await expect(region.cardWithdraw().first()).toBeVisible();
  await expect(region.cardSupply()).toHaveCount(0);

  await region.cardWithdrawOn(/mainnet|ethereum/i).click();
  await savings.fillAmount('10');
  await savings.reviewAndConfirm();

  await expect.poll(() => balanceOnFork(SUSDS, testAccount)).toBeLessThan(before);
  await expect(region.withdrawOnlyBanner()).toBeVisible();
});
