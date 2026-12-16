import {
  decodeFunctionResult,
  encodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  parseAbi,
  type Address
} from 'viem';
import {
  MESSAGE_TRANSMITTER_V2,
  TOKEN_MINTER_V2,
  USDS_PSM_WRAPPER,
  cctpL2Contracts,
  messageTransmitterV2Abi,
  tokenMinterV2Abi,
  type CctpL2NetworkId
} from '@/modules/bridge/adapters/cctp/contracts';
import { l2BridgeGateAbi, l2WithdrawalBridge } from '@/modules/bridge/adapters/nativeWithdrawal/contracts';
import { NetworkName } from '@/test/e2e/utils/constants';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { rpcAt } from '@/test/e2e/utils/rpcShim';
import type { CallStub } from './pageRpc';

const POCKET_ABI = parseAbi(['function pocket() view returns (address)']);
const WRAPPER_TIN_ABI = parseAbi(['function tin() view returns (uint256)']);

/** Above the test amount on every L2, including OP Mainnet where one burn carries 1 USDC. */
const OPEN_BURN_LIMIT = 10n ** 12n;

/** A fee on the wrapper's sell: the claim would end in USDC, not USDS. */
const HALTING_TIN = 10n ** 15n;

const sanitize = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const cleaned = message.replace(/https?:\/\/\S+/g, 'the fork');
  if (error instanceof Error) error.message = cleaned;
  return new Error(cleaned, { cause: error });
};

/** The fork RPC for `network`. Callers must not put it in an assertion message. */
export async function forkRpcUrl(network: NetworkName): Promise<string> {
  try {
    return await getRpcUrlFromFile(network);
  } catch (error) {
    throw sanitize(error);
  }
}

/** Where PSM3 on that L2 fork keeps the USDC it swaps out. */
export async function psm3Pocket(network: CctpL2NetworkId): Promise<Address> {
  try {
    const rpc = rpcAt(await forkRpcUrl(NetworkName[network]));
    const data = await rpc('eth_call', [
      {
        to: cctpL2Contracts(network).psm3,
        data: encodeFunctionData({ abi: POCKET_ABI, functionName: 'pocket' })
      },
      'latest'
    ]);
    return decodeFunctionResult({ abi: POCKET_ABI, functionName: 'pocket', data });
  } catch (error) {
    throw sanitize(error);
  }
}

/**
 * That L2's gate as this page reads it. CCTP's pause and burn cap read open, so a short
 * pocket is the reason the route falls back. Unichain's minter has no code on the fork,
 * and OP Mainnet's cap is 1 USDC, so those reads are answered here. SkyLink reads closed
 * while `skyLinkClosed` is set. A pocket balance is answered only when `pocketUsdc` is set,
 * so the real balance stands until a test drains it.
 */
export function l2GateStubs(
  network: CctpL2NetworkId,
  pocket: Address,
  {
    pocketUsdc,
    skyLinkClosed = false
  }: {
    pocketUsdc?: bigint;
    skyLinkClosed?: boolean;
  } = {}
): CallStub[] {
  const { usdc } = cctpL2Contracts(network);
  const skyLink = l2WithdrawalBridge(network).bridge;
  const stubs: CallStub[] = [
    {
      to: TOKEN_MINTER_V2,
      data: encodeFunctionData({ abi: tokenMinterV2Abi, functionName: 'paused' }),
      result: encodeFunctionResult({ abi: tokenMinterV2Abi, functionName: 'paused', result: false })
    },
    {
      to: MESSAGE_TRANSMITTER_V2,
      data: encodeFunctionData({ abi: messageTransmitterV2Abi, functionName: 'paused' }),
      result: encodeFunctionResult({ abi: messageTransmitterV2Abi, functionName: 'paused', result: false })
    },
    {
      to: TOKEN_MINTER_V2,
      data: encodeFunctionData({
        abi: tokenMinterV2Abi,
        functionName: 'burnLimitsPerMessage',
        args: [usdc]
      }),
      result: encodeFunctionResult({
        abi: tokenMinterV2Abi,
        functionName: 'burnLimitsPerMessage',
        result: OPEN_BURN_LIMIT
      })
    }
  ];
  if (pocketUsdc !== undefined) {
    stubs.push({
      to: usdc,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [pocket] }),
      result: encodeFunctionResult({ abi: erc20Abi, functionName: 'balanceOf', result: pocketUsdc })
    });
  }
  if (skyLinkClosed) {
    stubs.push({
      to: skyLink,
      data: encodeFunctionData({ abi: l2BridgeGateAbi, functionName: 'isOpen' }),
      result: encodeFunctionResult({ abi: l2BridgeGateAbi, functionName: 'isOpen', result: 0n })
    });
  }
  return stubs;
}

/** The mainnet wrapper's `tin()`, read while a claim sells USDC back to USDS. */
export function wrapperTinStub(): CallStub {
  return {
    to: USDS_PSM_WRAPPER,
    data: encodeFunctionData({ abi: WRAPPER_TIN_ABI, functionName: 'tin' }),
    result: encodeFunctionResult({ abi: WRAPPER_TIN_ABI, functionName: 'tin', result: HALTING_TIN })
  };
}
