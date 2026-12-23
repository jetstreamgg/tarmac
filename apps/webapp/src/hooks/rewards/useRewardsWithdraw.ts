import { usdsSkyRewardAbi } from '../generated';
import { useConnection, useChainId } from 'wagmi';
import { BatchWriteHook, BatchWriteHookParams } from '../hooks';
import { ZERO_ADDRESS } from '../constants';
import { getWriteContractCall, withGas } from '../shared/getWriteContractCall';
import { useTransactionFlow } from '../shared/useTransactionFlow';

export function useRewardsWithdraw({
  contractAddress,
  gas,
  onMutate = () => null,
  onSuccess = () => null,
  onError = () => null,
  onStart = () => null,
  amount,
  enabled: paramEnabled
}: Omit<BatchWriteHookParams, 'shouldUseBatch'> & {
  contractAddress: `0x${string}`;
  amount: bigint;
}): BatchWriteHook {
  const chainId = useChainId();
  const { address } = useConnection();

  const enabled = !!paramEnabled && !!address && address !== ZERO_ADDRESS && amount !== 0n;

  const withdrawCall = getWriteContractCall({
    to: contractAddress,
    abi: usdsSkyRewardAbi, // we should be able to use any rewards contract abi here
    functionName: 'withdraw',
    args: [amount]
  });

  // A single call: it always goes out as one sequential transaction.
  return useTransactionFlow({
    calls: contractAddress ? [withGas(withdrawCall, gas)] : [],
    chainId,
    enabled,
    shouldUseBatch: false,
    onMutate,
    onSuccess,
    onError,
    onStart
  });
}
