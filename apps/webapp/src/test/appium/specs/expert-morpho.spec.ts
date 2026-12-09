import { usdsRiskCapitalVaultAddress } from '@/hooks/generated';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { VaultPage } from '../pages/VaultPage';

// USDS Risk Capital, the vault the Expert Morpho widget used. That widget is
// gone: the phone reaches the same vault at /earn/vaults/morpho/:address.
// The Expert menu, the supply disclaimer, and the Merkl rewards route are not
// on this page. Rewards stay in the position-card unit tests.
//
// USDS has 18 decimals. The shared liquidity figure is 1e12 base units, which
// is a millionth of a USDS, so a withdraw would be capped. Report a figure
// larger than the vault's deposits instead.

const VAULT = usdsRiskCapitalVaultAddress[TENDERLY_CHAIN_ID];
const VAULT_NAME = 'USDS Risk Capital';
const AMPLE_USDS_LIQUIDITY = '1000000000000000000000000000000';

const openFunded = async () => {
  const vault = new VaultPage();
  await vault.reportAmpleLiquidity(AMPLE_USDS_LIQUIDITY);
  await vault.gotoConnected(VAULT);
  return vault;
};

describe('Expert Module - Morpho Vault', () => {
  it('Displays vault statistics', async () => {
    const vault = new VaultPage();
    await vault.gotoConnected(VAULT);
    await vault.expectReadOnlyShell();
  });

  it('Supply USDS to Morpho Vault', async () => {
    const vault = await openFunded();
    await vault.openSupplyModal(VAULT_NAME);
    await vault.fillAmount('10');
    await vault.expectSupplyRowContains('10');
    await vault.reviewAndConfirm();
    await vault.expectPosition();
  });

  it('Withdraw USDS from Morpho Vault', async () => {
    const vault = await openFunded();
    await vault.openSupplyModal(VAULT_NAME);
    await vault.fillAmount('20');
    await vault.reviewAndConfirm();
    await vault.expectPosition();

    await vault.openWithdrawModal(VAULT_NAME);
    await vault.fillAmount('5');
    await vault.reviewAndConfirm();
  });

  it('Use max button for supply', async () => {
    const vault = new VaultPage();
    await vault.gotoConnected(VAULT);
    await vault.openSupplyModal(VAULT_NAME);
    await vault.fillMax();
    await vault.expectParsedAmount(value => value === 900, 'Max should fill the 900 USDS balance');
    await vault.expectSupplyRow();
  });

  it('Use max button for withdrawal', async () => {
    const vault = await openFunded();
    await vault.openSupplyModal(VAULT_NAME);
    await vault.fillAmount('30');
    await vault.reviewAndConfirm();

    await vault.openWithdrawModal(VAULT_NAME);
    await vault.fillMax();
    await vault.expectParsedAmount(value => value >= 29, 'Max should fill the vault position');
  });

  it('Supply with insufficient USDS balance shows error', async () => {
    const vault = new VaultPage();
    await vault.gotoConnected(VAULT);
    await vault.openSupplyModal(VAULT_NAME);
    await vault.fillAmount('905');
    await vault.expectAmountError('Insufficient balance');
    await vault.expectReviewDisabled();
  });

  it('Withdraw with insufficient vault balance shows error', async () => {
    const vault = await openFunded();
    await vault.openSupplyModal(VAULT_NAME);
    await vault.fillAmount('10');
    await vault.reviewAndConfirm();

    await vault.openWithdrawModal(VAULT_NAME);
    await vault.fillAmount('110');
    await vault.expectAmountError('Amount exceeds your position');
    await vault.expectReviewDisabled();
  });

  it('Transaction overview updates when amount changes', async () => {
    const vault = new VaultPage();
    await vault.gotoConnected(VAULT);
    await vault.openSupplyModal(VAULT_NAME);

    await vault.fillAmount('10');
    await vault.expectSupplyRowContains('10');
    await vault.expectReviewEnabled();

    await vault.fillAmount('25');
    await vault.expectSupplyRowContains('25');

    await vault.fillAmount('');
    await vault.expectReviewDisabled();
  });
});
