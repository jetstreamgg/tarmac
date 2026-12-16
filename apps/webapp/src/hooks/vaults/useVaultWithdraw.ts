import { useConnection, useChainId } from 'wagmi';
import { BatchWriteHook, BatchWriteHookParams } from '../hooks';
import { usdsRiskCapitalVaultAbi } from '../generated';
import { getWriteContractCall, withGas } from '../shared/getWriteContractCall';
import { useTransactionFlow } from '../shared/useTransactionFlow';

/**
 * Hook for withdrawing assets from an ERC-4626 vault.
 *
 * The withdraw function burns shares and returns the underlying assets to the receiver.
 * Per ERC-4626: withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)
 *
 * No token approval is required for withdrawals since the user is burning their own
 * vault shares (which they already own) to receive the underlying assets.
 *
 * @param amount - The amount of underlying assets to withdraw (in asset decimals, e.g., 6 for USDC)
 * @param vaultAddress - The vault address to withdraw from (required)
 * @param enabled - Whether the hook is enabled
 * @param gas - Optional gas limit override
 * @param onMutate - Callback when transaction is initiated
 * @param onStart - Callback when transaction hash is received
 * @param onSuccess - Callback when transaction is confirmed
 * @param onError - Callback when transaction fails
 */
export function useVaultWithdraw({
  amount,
  vaultAddress,
  gas,
  onMutate = () => null,
  onSuccess = () => null,
  onError = () => null,
  onStart = () => null,
  enabled: activeTabEnabled = true
}: Omit<BatchWriteHookParams, 'shouldUseBatch'> & {
  amount: bigint;
  vaultAddress: `0x${string}`;
}): BatchWriteHook {
  const { address: connectedAddress, isConnected } = useConnection();
  const chainId = useChainId();

  const enabled =
    isConnected && !!amount && amount !== 0n && activeTabEnabled && !!connectedAddress && !!vaultAddress;

  // ERC-4626 withdraw signature: withdraw(uint256 assets, address receiver, address owner)
  // receiver: who receives the underlying assets (the user)
  // owner: who owns the shares being burned (the user)
  const withdrawCall = getWriteContractCall({
    to: vaultAddress,
    abi: usdsRiskCapitalVaultAbi,
    functionName: 'withdraw',
    args: [amount, connectedAddress!, connectedAddress!]
  });

  // A single call: it always goes out as one sequential transaction.
  return useTransactionFlow({
    calls: vaultAddress ? [withGas(withdrawCall, gas)] : [],
    chainId,
    enabled,
    shouldUseBatch: false,
    onMutate,
    onSuccess,
    onError,
    onStart
  });
}
