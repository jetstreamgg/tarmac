import { useConnection, useChainId } from 'wagmi';
import { BatchWriteHook, BatchWriteHookParams } from '../hooks';
import { useStUsdsData } from './useStUsdsData';
import { stUsdsAddress, stUsdsImplementationAbi } from '../generated';
import { getWriteContractCall, withGas } from '../shared/getWriteContractCall';
import { useTransactionFlow } from '../shared/useTransactionFlow';

export function useStUsdsWithdraw({
  amount,
  gas,
  onMutate = () => null,
  onSuccess = () => null,
  onError = () => null,
  onStart = () => null,
  enabled: activeTabEnabled = true,
  max = false
}: Omit<BatchWriteHookParams, 'shouldUseBatch'> & {
  amount: bigint;
  max?: boolean;
}): BatchWriteHook {
  const { address: connectedAddress, isConnected } = useConnection();
  const chainId = useChainId();
  const { data: stUsdsData } = useStUsdsData();

  // For max withdrawals, use redeem with shares to avoid dust from rate changes.
  // For partial withdrawals, use withdraw with the specified asset amount.
  // Note: When liquidity is constrained, Curve is used instead of this hook.
  const operationAmount = max
    ? (stUsdsData?.userStUsdsBalance ?? 0n) // redeem uses shares
    : amount; // withdraw uses assets

  const maxRedeemAssets = stUsdsData?.userSuppliedUsds ?? 0n;

  const enabled =
    isConnected &&
    !!stUsdsData &&
    activeTabEnabled &&
    !!connectedAddress &&
    operationAmount > 0n &&
    (max
      ? stUsdsData.userMaxWithdrawBuffered >= maxRedeemAssets
      : stUsdsData.userMaxWithdrawBuffered >= amount);

  const stUsdsContractAddress = stUsdsAddress[chainId as keyof typeof stUsdsAddress];
  const withdrawCall = getWriteContractCall({
    to: stUsdsContractAddress,
    abi: stUsdsImplementationAbi,
    functionName: max ? 'redeem' : 'withdraw',
    args: [operationAmount, connectedAddress!, connectedAddress!] as const
  });

  // A single call: it always goes out as one sequential transaction.
  return useTransactionFlow({
    calls: stUsdsContractAddress ? [withGas(withdrawCall, gas)] : [],
    chainId,
    enabled,
    shouldUseBatch: false,
    onMutate,
    onSuccess,
    onError,
    onStart
  });
}
