import {
  concat,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  keccak256,
  toHex,
  zeroHash,
  type Address,
  type Hex
} from 'viem';
import { l1ToL2Alias } from '@/modules/bridge/adapters/nativeDeposit/arbitrumQuote';
import {
  ARBITRUM_DEPOSIT,
  ARB_RETRYABLE_TX,
  NODE_INTERFACE,
  arbRetryableTxAbi,
  nodeInterfaceAbi
} from '@/modules/bridge/adapters/nativeDeposit/contracts';
import { ANYONE } from './constants';
import { aggregate3Answer, same, type Rpc } from './rpcShim';

/**
 * The Arbitrum fork runs ArbRetryableTx's views but never creates a ticket. This state is what
 * the page's fetch wrapper answers from, and what a device test updates after it relays a deposit.
 * Bigints are decimal strings so the state survives sessionStorage.
 */
export type ArbitrumShimState = {
  tickets: Record<string, { ticketId: Hex; data: Hex; timeout: string | null }>;
  receipts: Record<string, unknown>;
  transactions: Record<string, unknown>;
  scheduledElsewhere: RpcLog[];
  sequence: string;
  seen: {
    estimates: { args: unknown[]; gas: string }[];
    gasPrices: string[];
    sent: { action: 'redeem' | 'keepalive'; from: string; data: Hex; gas: string; hash: Hex }[];
  };
};

type RpcLog = { address: Address; topics: Hex[]; data: Hex; [field: string]: unknown };
type RpcReceipt = { transactionHash: Hex; status: Hex; logs: RpcLog[]; [field: string]: unknown };
type RpcTransaction = { hash: Hex; [field: string]: unknown };

const LIFETIME_S = 7n * 86_400n;
const KEEPALIVE_GAS = 100_000n;
const ALIASED_GATEWAY = l1ToL2Alias(ARBITRUM_DEPOSIT.l1Gateway);
const NO_CODE = '0x000000000000000000000000000000000000dEaD' as Address;
const nowS = () => BigInt(Math.floor(Date.now() / 1000));

export const ARBITRUM_SHIM_KEY = '__arbitrumShim';

export const emptyArbitrumShimState = (): ArbitrumShimState => ({
  tickets: {},
  receipts: {},
  transactions: {},
  scheduledElsewhere: [],
  sequence: '0',
  seen: { estimates: [], gasPrices: [], sent: [] }
});

export type ArbitrumShimApi = {
  redeemElsewhere(ticketId: string): Promise<boolean>;
  setTicketTimeout(ticketId: string, seconds: string | null): Promise<void>;
  readSeen(): ArbitrumShimState['seen'];
  registerRelay(body: string): Promise<void>;
};

declare global {
  interface Window {
    __arbitrumShimApi?: ArbitrumShimApi;
  }
}

const jsonSafe = (value: unknown): unknown =>
  typeof value === 'bigint' ? value.toString() : Array.isArray(value) ? value.map(jsonSafe) : value;

const log = (receipt: RpcReceipt, index: number, topics: Hex[], data: Hex): RpcLog => ({
  address: ARB_RETRYABLE_TX,
  topics,
  data,
  blockHash: receipt.blockHash,
  blockNumber: receipt.blockNumber,
  transactionHash: receipt.transactionHash,
  transactionIndex: receipt.transactionIndex,
  logIndex: toHex(index),
  removed: false
});

const redeemScheduled = (receipt: RpcReceipt, ticketId: Hex, retryTxHash: Hex, sequenceNum: bigint) =>
  log(
    receipt,
    0,
    encodeEventTopics({
      abi: arbRetryableTxAbi,
      eventName: 'RedeemScheduled',
      args: { ticketId, retryTxHash, sequenceNum }
    }) as Hex[],
    encodeAbiParameters(
      [{ type: 'uint64' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }],
      [0n, ALIASED_GATEWAY, 0n, 0n]
    )
  );

const liveTicket = (state: ArbitrumShimState, ticketId: unknown) => {
  const ticket = typeof ticketId === 'string' ? state.tickets[ticketId.toLowerCase()] : undefined;
  return ticket?.timeout != null ? ticket : undefined;
};

const decodeTicketCall = (state: ArbitrumShimState, data: Hex) => {
  try {
    const call = decodeFunctionData({ abi: arbRetryableTxAbi, data });
    return { functionName: call.functionName, ticket: liveTicket(state, call.args?.[0]) };
  } catch {
    return undefined;
  }
};

const ticketCallResult = (state: ArbitrumShimState, to: unknown, data: Hex): Hex | undefined => {
  if (!same(to, ARB_RETRYABLE_TX)) return undefined;
  const call = decodeTicketCall(state, data);
  if (!call?.ticket?.timeout) return undefined;
  const timeout = BigInt(call.ticket.timeout);
  if (call.functionName === 'getTimeout' || call.functionName === 'keepalive')
    return encodeFunctionResult({
      abi: arbRetryableTxAbi,
      functionName: call.functionName,
      result: call.functionName === 'keepalive' ? timeout + LIFETIME_S : timeout
    });
  if (call.functionName === 'redeem')
    return encodeFunctionResult({ abi: arbRetryableTxAbi, functionName: 'redeem', result: zeroHash });
  return undefined;
};

const sendFromAlias = async (fork: Rpc, to: Address, data: Hex, gas: bigint) => {
  await fork('tenderly_setBalance', [[ALIASED_GATEWAY], toHex(10n ** 18n)]);
  const hash = (await fork('eth_sendTransaction', [
    { from: ALIASED_GATEWAY, to, data, gas: toHex(gas) }
  ])) as Hex;
  const [receipt, transaction] = await Promise.all([
    fork('eth_getTransactionReceipt', [hash]) as Promise<RpcReceipt>,
    fork('eth_getTransactionByHash', [hash]) as Promise<RpcTransaction>
  ]);
  return { hash, receipt, transaction };
};

const mintEstimate = async (fork: Rpc, data: Hex) =>
  BigInt(await fork('eth_estimateGas', [{ from: ALIASED_GATEWAY, to: ARBITRUM_DEPOSIT.l2Gateway, data }]));

const intrinsicGas = async (fork: Rpc, data: Hex) =>
  BigInt(await fork('eth_estimateGas', [{ from: ALIASED_GATEWAY, to: NO_CODE, data }]));

const synthesize = (
  state: ArbitrumShimState,
  hash: Hex,
  carrier: { receipt: RpcReceipt; transaction: RpcTransaction },
  from: Address,
  data: Hex,
  logs: (receipt: RpcReceipt) => RpcLog[]
) => {
  const receipt: RpcReceipt = {
    ...carrier.receipt,
    transactionHash: hash,
    from,
    to: ARB_RETRYABLE_TX,
    status: '0x1',
    logs: []
  };
  receipt.logs = logs(receipt);
  state.receipts[hash.toLowerCase()] = receipt;
  state.transactions[hash.toLowerCase()] = {
    ...carrier.transaction,
    hash,
    from,
    to: ARB_RETRYABLE_TX,
    input: data
  };
};

/** A relayed deposit's ticket. A mint that ran has no deadline; a failed auto-redeem lives seven days. */
export function registerArbitrumRelay(
  state: ArbitrumShimState,
  relay: { ticket: { ticketId: Hex; data: Hex }; minted: boolean; receipt: unknown }
) {
  const id = relay.ticket.ticketId.toLowerCase();
  state.tickets[id] = {
    ticketId: relay.ticket.ticketId,
    data: relay.ticket.data,
    timeout: relay.minted ? null : String(nowS() + LIFETIME_S)
  };
  state.receipts[id] = relay.receipt;
}

/** `seconds` from now, or null once the ticket has expired. */
export function setArbitrumTicketTimeout(state: ArbitrumShimState, ticketId: Hex, seconds: string | null) {
  const ticket = state.tickets[ticketId.toLowerCase()];
  if (!ticket) throw new Error('Unknown ticket');
  ticket.timeout = seconds === null ? null : String(nowS() + BigInt(seconds));
}

/** A redeem another wallet sends. Its RedeemScheduled log is merged into the page's log reads. */
export async function redeemArbitrumElsewhere(state: ArbitrumShimState, ticketId: Hex, fork: Rpc) {
  const ticket = liveTicket(state, ticketId);
  if (!ticket) throw new Error('No live ticket');
  const data = encodeFunctionData({
    abi: arbRetryableTxAbi,
    functionName: 'redeem',
    args: [ticket.ticketId]
  });
  const retry = await sendFromAlias(
    fork,
    ARBITRUM_DEPOSIT.l2Gateway,
    ticket.data,
    await mintEstimate(fork, ticket.data)
  );
  const sequence = BigInt(state.sequence) + 1n;
  state.sequence = sequence.toString();
  const hash = keccak256(concat([ticket.ticketId, toHex(sequence, { size: 32 })]));
  synthesize(state, hash, retry, ANYONE, data, receipt => [
    redeemScheduled(receipt, ticket.ticketId, retry.hash, sequence)
  ]);
  const stored = state.receipts[hash.toLowerCase()] as RpcReceipt;
  state.scheduledElsewhere.push(...stored.logs);
  const minted = retry.receipt.status === '0x1';
  if (minted) ticket.timeout = null;
  return minted;
}

/** One Arbitrum JSON-RPC call. Undefined leaves it to the fork. Mutates `state`. */
export async function answerArbitrum(
  state: ArbitrumShimState,
  request: { method?: string; params?: unknown[] },
  fork: Rpc
): Promise<{ result: unknown } | undefined> {
  const { method, params = [] } = request;
  const tx = params[0] as { from?: Address; to?: string; data?: Hex; input?: Hex; gas?: Hex } | undefined;
  const data = tx?.data ?? tx?.input;
  switch (method) {
    case 'eth_gasPrice': {
      const price = BigInt(await fork(method, []));
      state.seen.gasPrices.push(price.toString());
      return { result: toHex(price) };
    }
    case 'eth_estimateGas': {
      if (!data) return undefined;
      if (same(tx?.to, NODE_INTERFACE)) {
        const { args } = decodeFunctionData({ abi: nodeInterfaceAbi, data });
        const gas = await mintEstimate(fork, args[6]);
        state.seen.estimates.push({ args: [...args].map(jsonSafe), gas: gas.toString() });
        return { result: toHex(gas) };
      }
      if (!same(tx?.to, ARB_RETRYABLE_TX)) return undefined;
      const call = decodeTicketCall(state, data);
      if (!call?.ticket) return undefined;
      if (call.functionName === 'redeem')
        return { result: toHex(await mintEstimate(fork, call.ticket.data)) };
      if (call.functionName === 'keepalive') return { result: toHex(KEEPALIVE_GAS) };
      return undefined;
    }
    case 'eth_call': {
      if (!data) return undefined;
      const result =
        ticketCallResult(state, tx?.to, data) ??
        (await aggregate3Answer(fork, { to: tx?.to, data, block: params[1] }, (target, callData) =>
          ticketCallResult(state, target, callData)
        ));
      return result ? { result } : undefined;
    }
    case 'eth_getLogs': {
      const filter = params[0] as {
        address?: string;
        topics?: (Hex | null)[];
        fromBlock?: Hex;
        toBlock?: Hex;
      };
      if (!state.scheduledElsewhere.length || !same(filter?.address, ARB_RETRYABLE_TX)) return undefined;
      const [topic, ticketId] = filter.topics ?? [];
      const extra = state.scheduledElsewhere.filter(
        entry =>
          same(topic, entry.topics[0]) &&
          (!ticketId || same(ticketId, entry.topics[1])) &&
          (!filter.fromBlock || BigInt(entry.blockNumber as Hex) >= BigInt(filter.fromBlock)) &&
          (!filter.toBlock || BigInt(entry.blockNumber as Hex) <= BigInt(filter.toBlock))
      );
      if (!extra.length) return undefined;
      return { result: [...((await fork(method, params)) as RpcLog[]), ...extra] };
    }
    case 'eth_getTransactionReceipt': {
      const receipt = state.receipts[String(params[0]).toLowerCase()];
      return receipt ? { result: receipt } : undefined;
    }
    case 'eth_getTransactionByHash': {
      const transaction = state.transactions[String(params[0]).toLowerCase()];
      return transaction ? { result: transaction } : undefined;
    }
    case 'eth_sendTransaction': {
      if (!data || !tx?.from || !same(tx.to, ARB_RETRYABLE_TX)) return undefined;
      const call = decodeTicketCall(state, data);
      const ticket = call?.ticket;
      if (!ticket || (call.functionName !== 'redeem' && call.functionName !== 'keepalive')) return undefined;
      const gas = BigInt(tx.gas ?? '0x0');
      const sequence = BigInt(state.sequence) + 1n;
      state.sequence = sequence.toString();
      const hash = keccak256(concat([ticket.ticketId, toHex(sequence, { size: 32 })]));
      state.seen.sent.push({ action: call.functionName, from: tx.from, data, gas: gas.toString(), hash });
      if (call.functionName === 'redeem') {
        const retry = await sendFromAlias(fork, ARBITRUM_DEPOSIT.l2Gateway, ticket.data, gas);
        if (retry.receipt.status === '0x1') ticket.timeout = null;
        synthesize(state, hash, retry, tx.from, data, receipt => [
          redeemScheduled(receipt, ticket.ticketId, retry.hash, sequence)
        ]);
      } else {
        ticket.timeout = String(BigInt(ticket.timeout!) + LIFETIME_S);
        const newTimeout = BigInt(ticket.timeout);
        const carrier = await sendFromAlias(fork, NO_CODE, '0x', await intrinsicGas(fork, '0x'));
        synthesize(state, hash, carrier, tx.from, data, receipt => [
          log(
            receipt,
            0,
            encodeEventTopics({
              abi: arbRetryableTxAbi,
              eventName: 'LifetimeExtended',
              args: { ticketId: ticket.ticketId }
            }) as Hex[],
            encodeAbiParameters([{ type: 'uint256' }], [newTimeout])
          )
        ]);
      }
      return { result: hash };
    }
    default:
      return undefined;
  }
}
