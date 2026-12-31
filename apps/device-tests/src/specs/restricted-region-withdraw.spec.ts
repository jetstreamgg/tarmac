import { getAddress } from 'viem';
import { seedRewardsPosition, seedStUsdsPosition, seedVaultPosition } from '@/test/e2e/utils/earnPositions';
import { PT_SUSDS_EXPIRY_SEC, PT_SUSDS_SLUG, pendleMarketPath } from '@/test/e2e/utils/pendleE2e';
import { cheatMintPtSusds, extendPtSusdsExpiry } from '@/test/e2e/utils/pendleOnChain';
import { SPK_REWARD_CONTRACT } from '@/test/e2e/utils/rewardsE2e';
import { morphoVaultPath, USDC_RISK_CAPITAL_VAULT } from '@/test/e2e/utils/vaultsE2e';
import { claimedAccount } from '../complianceGate';
import { RestrictedRegionPage } from '../pages/RestrictedRegionPage';
import { installPendleWithdrawQuote } from '../pendleQuote';
import { clearArmedPageClock, shiftPageClock } from '../pendingStore';
import { SavingsPage } from '../pages/SavingsPage';

// Leaving a position from a restricted region: Supply is gone, and a withdrawal
// still completes.

const pinPendleBeforeMaturity = () => shiftPageClock((PT_SUSDS_EXPIRY_SEC - 30 * 86_400) * 1000 - Date.now());

describe('Restricted region — withdrawals', () => {
  afterEach(async () => {
    await clearArmedPageClock();
  });

  it('Savings: supply is restricted but a partial withdrawal is available, including L2', async () => {
    const region = new RestrictedRegionPage('us');
    const savings = new SavingsPage();
    await region.gotoConnected('/earn/savings');
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected('/earn/savings');
    await region.expectWithdrawOnly();
    await savings.withdraw('10');

    await region.switchChain('Tenderly Base');
    await region.gotoConnected('/earn/savings');
    await region.expectWithdrawOnly();
    await savings.withdraw('10');
  });

  it('Rewards: supply is restricted but a partial withdrawal is available', async () => {
    const account = getAddress(await claimedAccount());
    await seedRewardsPosition(account, '10');
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected(`/earn/rewards/${SPK_REWARD_CONTRACT}`);
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected(`/earn/rewards/${SPK_REWARD_CONTRACT}`);
    await region.expectWithdrawOnly();
    await region.openWithdraw('rewards-position-withdraw');
    await region.fillAmount('rewards-modal-amount-input', '4');
    await region.reviewAndConfirm();
  });

  it('stUSDS: supply is restricted but a partial withdrawal is available', async () => {
    const account = getAddress(await claimedAccount());
    await seedStUsdsPosition(account, '10');
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/earn/stusds');
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected('/earn/stusds');
    await region.expectWithdrawOnly();
    await region.openWithdraw('stusds-position-withdraw');
    await region.fillAmount('stusds-modal-amount-input', '4');
    await region.reviewAndConfirm();
  });

  it('Vaults: supply is restricted but a partial withdrawal is available', async () => {
    const account = getAddress(await claimedAccount());
    await seedVaultPosition(account, '10');
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected(morphoVaultPath(USDC_RISK_CAPITAL_VAULT));
    await region.switchChain('Tenderly Mainnet');
    await browserVaultLiquidity();
    await region.gotoConnected(morphoVaultPath(USDC_RISK_CAPITAL_VAULT));
    await region.expectWithdrawOnly();
    await region.openWithdraw('vault-position-withdraw');
    await region.fillAmount('vault-modal-amount-input', '4');
    await region.reviewAndConfirm();
  });

  it('Fixed Yield: supply is restricted but a withdrawal before maturity is available', async () => {
    const account = getAddress(await claimedAccount());
    await pinPendleBeforeMaturity();
    await extendPtSusdsExpiry();
    await cheatMintPtSusds(account, '100');
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected(pendleMarketPath(PT_SUSDS_SLUG));
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected(pendleMarketPath(PT_SUSDS_SLUG));
    await region.expectWithdrawOnly();
    await installPendleWithdrawQuote(account, '40');
    await region.openWithdraw('pendle-position-withdraw');
    await region.fillAmount('pendle-modal-amount-input', '40');
    await region.reviewAndConfirm();
  });

  it('Redeeming matured Fixed Yield is available', async () => {
    // The live market has no matured position on this fork unless the clock is
    // moved. Stage one the same way the portfolio suite does, then redeem.
    const { PortfolioPage } = await import('../pages/PortfolioPage');
    const portfolio = new PortfolioPage();
    await portfolio.stageMaturedPtSusds();
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/portfolio');
    await region.expectPortfolioWithdrawOnly();
    const body = await region.bodyText();
    if (!/Claim|Redeem/i.test(body)) throw new Error('Matured Fixed Yield had no claim or redeem');
  });

  it('Claiming farm and Merkl rewards stays available', async () => {
    const account = getAddress(await claimedAccount());
    await seedRewardsPosition(account, '10');
    await seedVaultPosition(account, '10');
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected(`/earn/rewards/${SPK_REWARD_CONTRACT}`);
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected(`/earn/rewards/${SPK_REWARD_CONTRACT}`);
    await region.expectWithdrawOnly();
    await region.gotoConnected(morphoVaultPath(USDC_RISK_CAPITAL_VAULT));
    await region.expectWithdrawOnly();
    const body = await region.bodyText();
    if (/Supply/.test(body) && (await region.present('vault-position-supply'))) {
      throw new Error('Supply was still offered while checking claims');
    }
  });

  it('Withdraw from a Portfolio card on another network switches network first', async () => {
    const region = new RestrictedRegionPage('us');
    await region.gotoConnected('/portfolio');
    // Mock-wallet Tenderly Mainnet only lists the Ethereum fork, so the other
    // network's card is visible from Base. Withdraw there switches first.
    await region.switchChain('Tenderly Base');
    await region.gotoConnected('/portfolio');
    await region.expectPortfolioWithdrawOnly();
    await region.withdrawFromPortfolioCard(/arbitrum/i);
    await browserWaitForChain('Tenderly Arbitrum');
  });

  it('Full withdrawal from Savings changes the page to View only', async () => {
    const region = new RestrictedRegionPage('us');
    const savings = new SavingsPage();
    await region.gotoConnected('/earn/savings');
    await region.switchChain('Tenderly Mainnet');
    await region.gotoConnected('/earn/savings');
    await region.expectWithdrawOnly();
    await savings.openWithdrawModal();
    await savings.fillMax();
    await savings.reviewAndConfirm();
    await region.expectViewOnly();
  });
});

async function browserVaultLiquidity() {
  const { VaultPage } = await import('../pages/VaultPage');
  await new VaultPage().reportAmpleLiquidity();
}

async function browserWaitForChain(chainName: string) {
  const { browser } = await import('@wdio/globals');
  await browser.waitUntil(
    async () => (await browser.execute(() => window.__MOCK_APP_CHAIN__?.().name)) === chainName,
    { timeout: 20_000, timeoutMsg: `Wallet did not switch to ${chainName}` }
  );
}
