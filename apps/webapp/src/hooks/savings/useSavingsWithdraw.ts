import { useConnection, useChainId } from 'wagmi';
import { BatchWriteHook, BatchWriteHookParams } from '../hooks';
import { useSavingsData } from './useSavingsData';
import {
  useReadSavingsUsds,
  sUsdsAddress,
  sUsdsImplementationAbi,
  useReadSavingsUsdsBalanceOf
} from './useReadSavingsUsds';
import { getWriteContractCall, withGas } from '../shared/getWriteContractCall';
import { useTransactionFlow } from '../shared/useTransactionFlow';

export function useSavingsWithdraw({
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
  const { data: savingsData } = useSavingsData();

  // Max redeems the whole share balance rather than withdrawing `maxWithdraw`
  // assets: the share count doesn't accrue, so the call stays the same block to
  // block and burns every share, leaving no dust.
  const { data: shares } = useReadSavingsUsdsBalanceOf({
    args: connectedAddress ? [connectedAddress] : undefined,
    chainId: chainId as keyof typeof useReadSavingsUsds,
    query: {
      enabled: !!max && !!connectedAddress
    }
  });

  const enabled =
    isConnected &&
    activeTabEnabled &&
    !!connectedAddress &&
    (max
      ? !!shares && shares > 0n
      : // Only enabled if user has a balance in Savings which is GTE the amount to withdraw
        !!savingsData && savingsData.userSavingsBalance >= amount && amount > 0n);

  const savingsAddress = sUsdsAddress[chainId as keyof typeof sUsdsAddress];
  const withdrawCall = getWriteContractCall({
    to: savingsAddress,
    abi: sUsdsImplementationAbi,
    functionName: max ? 'redeem' : 'withdraw',
    args: [max ? (shares ?? 0n) : amount, connectedAddress!, connectedAddress!]
  });

  // A single call: it always goes out as one sequential transaction.
  return useTransactionFlow({
    calls: savingsAddress ? [withGas(withdrawCall, gas)] : [],
    chainId,
    enabled,
    shouldUseBatch: false,
    onMutate,
    onSuccess,
    onError,
    onStart
  });
}
