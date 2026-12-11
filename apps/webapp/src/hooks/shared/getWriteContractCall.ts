import { Abi, Call, ContractFunctionArgs, ContractFunctionName } from 'viem';

/**
 * Helper function to get type inference for `functionName` and `args` based on the ABI
 */
export function getWriteContractCall<
  const abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, 'nonpayable' | 'payable'>,
  args extends ContractFunctionArgs<abi, 'nonpayable' | 'payable', functionName>
>(parameters: { to: `0x${string}`; abi: abi; functionName: functionName; args: args }): Call {
  return parameters as Call;
}

/**
 * Attaches a gas limit to a call, for a call whose wallet estimate is known to be too
 * low. Returns the call untouched when none is given, so its shape stays a plain `Call`.
 */
export function withGas(call: Call, gas: bigint | undefined): Call & { gas?: bigint } {
  return gas === undefined ? call : { ...call, gas };
}
