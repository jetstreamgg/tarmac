import { useChainId } from 'wagmi';
import { erc20Abi } from 'viem';
import { BatchWriteHook, BatchWriteHookParams } from '../../src/hooks/hooks';
import { useConnection } from 'wagmi';
import { usdtAbi, usdtAddress } from '../../src/hooks/generated';
import { getWriteContractCall, withGas } from '../../src/hooks/shared/getWriteContractCall';
import { useTransactionFlow } from '../../src/hooks/shared/useTransactionFlow';

// Returns the tx hash
type ApproveHookParams = Omit<BatchWriteHookParams, 'shouldUseBatch'> & {
  contractAddress?: `0x${string}`;
  spender?: `0x${string}`;
  amount?: bigint;
};
export function useApproveToken({
  contractAddress,
  onMutate = () => null,
  onSuccess = () => null,
  onError = () => null,
  onStart = () => null,
  spender,
  amount,
  gas,
  enabled: paramEnabled = true
}: ApproveHookParams): BatchWriteHook {
  const chainId = useChainId();
  const { isConnected } = useConnection();
  const isUsdt = contractAddress === usdtAddress[chainId as keyof typeof usdtAddress];

  const enabled = isConnected && !!spender && !!amount && paramEnabled;

  const approveCall =
    contractAddress &&
    getWriteContractCall({
      // Token contract address
      to: contractAddress,
      // USDT's ABI slightly differs from the standard ERC20 ABI, using the ERC20 one causes the simulation to fail
      abi: isUsdt ? usdtAbi : erc20Abi,
      functionName: 'approve',
      // spender is the contract address of the contract that will spend the tokens
      args: [spender!, amount!]
    });

  return useTransactionFlow({
    calls: approveCall ? [withGas(approveCall, gas)] : [],
    enabled,
    shouldUseBatch: false,
    chainId,
    onMutate,
    onSuccess,
    onError,
    onStart
  });
}
