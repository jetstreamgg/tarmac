import { usdcRiskCapitalVaultAddress } from '@/hooks/generated';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { VaultPage } from '../pages/VaultPage';

// USDC Risk Capital on /earn/vaults/morpho/:address. The same cases as the
// Playwright suite, on the device. Vaults are mainnet-only.

const VAULT = usdcRiskCapitalVaultAddress[TENDERLY_CHAIN_ID];
const VAULT_NAME = 'USDC Risk Capital';

describe('Morpho vaults', () => {
  it('USDC Risk Capital vault renders chart, strategy and transactions', async () => {
    const vault = new VaultPage();
    await vault.gotoConnected(VAULT);
    await vault.expectReadOnlyShell();
  });

  it('Supply modal validates the amount before enabling Review', async () => {
    const vault = new VaultPage();
    await vault.gotoConnected(VAULT);
    await vault.openSupplyModal(VAULT_NAME);

    await vault.expectReviewDisabled();

    await vault.fillAmount('999999999');
    await vault.expectAmountError('Insufficient balance');
    await vault.expectReviewDisabled();

    await vault.fillAmount('10');
    await vault.expectAmountError(null);
    await vault.expectSupplyRow();
    await vault.expectReviewEnabled();
  });

  it('Max fills the full wallet balance', async () => {
    const vault = new VaultPage();
    await vault.gotoConnected(VAULT);
    await vault.openSupplyModal(VAULT_NAME);
    await vault.fillMax();
  });

  it('Supplies USDC and withdraws it back', async () => {
    const vault = new VaultPage();
    await vault.reportAmpleLiquidity();
    await vault.gotoConnected(VAULT);

    await vault.openSupplyModal(VAULT_NAME);
    await vault.fillAmount('10');
    await vault.reviewAndConfirm();

    await vault.expectPosition();

    await vault.openWithdrawModal(VAULT_NAME);
    await vault.fillAmount('9');
    await vault.reviewAndConfirm();
  });
});
