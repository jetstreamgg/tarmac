import { useConnection, useChainId } from 'wagmi';
import { BatchWriteHook, BatchWriteHookParams } from '../hooks';
import { usdsRiskCapitalVaultAbi } from '../generated';
import { getWriteContractCall, withGas } from '../shared/getWriteContractCall';
import { useTransactionFlow } from '../shared/useTransactionFlow';

/**
 * Hook for redeeming shares from an ERC-4626 vault.
 *
 * The redeem function burns a specific amount of shares and returns the underlying assets.
 * Per ERC-4626: redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)
 *
 * Use this hook instead of withdraw when the user wants to withdraw their full balance
 * to avoid leaving dust in the contract. The widget should use redeem when the user
 * clicks "Max" or withdraws their entire position.
 *
 * No token approval is required for redemptions since the user is burning their own
 * vault shares (which they already own) to receive the underlying assets.
 *
 * @param shares - The amount of vault shares to redeem (in vault share decimals)
 * @param vaultAddress - The vault address to redeem from (required)
 * @param enabled - Whether the hook is enabled
 * @param gas - Optional gas limit override
 * @param onMutate - Callback when transaction is initiated
 * @param onStart - Callback when transaction hash is received
 * @param onSuccess - Callback when transaction is confirmed
 * @param onError - Callback when transaction fails
 */
export function useVaultRedeem({
  shares,
  vaultAddress,
  gas,
  onMutate = () => null,
  onSuccess = () => null,
  onError = () => null,
  onStart = () => null,
  enabled: activeTabEnabled = true
}: Omit<BatchWriteHookParams, 'shouldUseBatch'> & {
  shares: bigint;
  vaultAddress: `0x${string}`;
}): BatchWriteHook {
  const { address: connectedAddress, isConnected } = useConnection();
  const chainId = useChainId();

  const enabled =
    isConnected && !!shares && shares !== 0n && activeTabEnabled && !!connectedAddress && !!vaultAddress;

  // ERC-4626 redeem signature: redeem(uint256 shares, address receiver, address owner)
  // shares: the amount of vault shares to burn
  // receiver: who receives the underlying assets (the user)
  // owner: who owns the shares being burned (the user)
  const redeemCall = getWriteContractCall({
    to: vaultAddress,
    abi: usdsRiskCapitalVaultAbi,
    functionName: 'redeem',
    args: [shares, connectedAddress!, connectedAddress!]
  });

  // A single call: it always goes out as one sequential transaction.
  return useTransactionFlow({
    calls: vaultAddress ? [withGas(redeemCall, gas)] : [],
    chainId,
    enabled,
    shouldUseBatch: false,
    onMutate,
    onSuccess,
    onError,
    onStart
  });
}
