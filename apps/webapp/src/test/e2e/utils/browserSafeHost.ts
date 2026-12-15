/**
 * The device page cannot expose a Node function or route the Safe Transaction
 * Service. The mock build installs this host when a device test stored a Safe
 * under `__mockSafe`. The queue lives in that same sessionStorage entry, so a
 * reload keeps it and the test process can execute the next one.
 */
import {
  concat,
  encodeFunctionData,
  encodePacked,
  getAddress,
  isAddressEqual,
  pad,
  parseAbi,
  size,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex
} from 'viem';
import { arbitrum, base, optimism, unichain } from 'viem/chains';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import type { MockSafeHostRequest } from '@/data/wagmi/config/safeMockConnector';
import { SAFE_TRANSACTION_SERVICE_URL } from '@/hooks/shared/constants';
import { MOCK_SAFE_STORAGE_KEY } from './mockStorage';

declare global {
  interface Window {
    __mockSafeAnswerFetch?: (url: string, init?: RequestInit) => Promise<Response | null>;
  }
}

const SAFE_1_4_1 = {
  singleton: '0x41675C099F32341bf84BFc5382aF534df5C7461a',
  multiSendCallOnly: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2',
  fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99'
} as const satisfies Record<string, Address>;

const CHAIN_ID: Record<string, number> = {
  mainnet: TENDERLY_CHAIN_ID,
  base: base.id,
  arbitrum: arbitrum.id,
  optimism: optimism.id,
  unichain: unichain.id
};

const safeAbi = parseAbi([
  'function nonce() view returns (uint256)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes32)'
]);

const multiSendAbi = parseAbi(['function multiSend(bytes transactions) payable']);

const RPC_ALLOWLIST = new Set([
  'eth_call',
  'eth_getBalance',
  'eth_getCode',
  'eth_getStorageAt',
  'eth_getLogs',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
  'eth_getTransactionCount',
  'eth_gasPrice',
  'eth_estimateGas'
]);

type Call = { to: Address; value: string; data: Hex };

type StoredExecution = {
  transactionHash: Hex;
  blockNumber: number;
  executor: Address;
  executionDate: string;
  isSuccessful: boolean;
  gasUsed: number;
  fee: string;
  ethGasPrice: string;
  signers: Address[];
  signatures: Hex;
};

type StoredTx = {
  network: string;
  safeTxHash: Hex;
  to: Address;
  value: string;
  data: Hex;
  operation: 0 | 1;
  safeTxGas: string;
  nonce: string;
  calls: Call[];
  multiSendTransactions: Hex | null;
  submissionDate: string;
  execution: StoredExecution | null;
};

type SafeState = {
  safe: Address;
  owners: Address[];
  threshold: number;
  network: string;
  networks: string[];
  rpcUrls: Record<string, string>;
  txs: StoredTx[];
  unmocked: string[];
  /** Networks whose Safe info read answers 500, as a transaction service that is down. */
  failSafeInfoOn?: string[];
};

const isoNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const maskHex = (text: string) =>
  text.replace(/0x[0-9a-fA-F]{64}/g, '{hash}').replace(/0x[0-9a-fA-F]{40}/g, '{address}');

const readState = (): SafeState | null => {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(MOCK_SAFE_STORAGE_KEY) || 'null') as SafeState | null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const writeState = (state: SafeState) => {
  sessionStorage.setItem(MOCK_SAFE_STORAGE_KEY, JSON.stringify(state));
};

/** Re-reads before writing, so a queue update and an execution record do not erase each other. */
const updateState = (mutate: (state: SafeState) => void) => {
  const state = readState();
  if (!state) return;
  mutate(state);
  writeState(state);
};

const originalFetch = () =>
  (window as Window & { __rpcShim?: { orig: typeof fetch } }).__rpcShim?.orig ?? window.fetch.bind(window);

const rpc = async (state: SafeState, network: string, method: string, params: unknown[]) => {
  const url = state.rpcUrls[network];
  if (!url) throw new Error(`Mock Safe: ${network} has no fork`);
  let response: Response;
  try {
    response = await originalFetch()(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fork request failed';
    throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
  }
  const body = (await response.json()) as { result?: unknown; error?: { message?: string } };
  if (body.error)
    throw new Error((body.error.message || 'fork request failed').replace(/https?:\/\/\S+/g, 'the fork'));
  return body.result;
};

const txServiceNetwork = (url: URL) =>
  Object.keys(CHAIN_ID).find(network => SAFE_TRANSACTION_SERVICE_URL[CHAIN_ID[network]] === url.origin);

const encodeMultiSend = (calls: Call[]): Hex =>
  concat(
    calls.map(call =>
      encodePacked(
        ['uint8', 'address', 'uint256', 'uint256', 'bytes'],
        [0, call.to, BigInt(call.value), BigInt(size(call.data)), call.data]
      )
    )
  );

const queuedOn = (state: SafeState, network: string) =>
  state.txs
    .filter(tx => tx.network === network && !tx.execution)
    .sort((a, b) => Number(BigInt(a.nonce) - BigInt(b.nonce)));

let lastPropose = Promise.resolve();

const propose = async (state: SafeState, network: string, calls: Call[], safeTxGas: bigint) => {
  const multiSendTransactions = calls.length > 1 ? encodeMultiSend(calls) : null;
  const to = multiSendTransactions ? SAFE_1_4_1.multiSendCallOnly : calls[0].to;
  const value = multiSendTransactions ? 0n : BigInt(calls[0].value);
  const data = multiSendTransactions
    ? encodeFunctionData({ abi: multiSendAbi, functionName: 'multiSend', args: [multiSendTransactions] })
    : calls[0].data;
  const operation = multiSendTransactions ? 1 : 0;
  const nonce =
    BigInt(
      (await rpc(state, network, 'eth_call', [
        {
          to: state.safe,
          data: encodeFunctionData({ abi: safeAbi, functionName: 'nonce' })
        },
        'latest'
      ])) as string
    ) + BigInt(queuedOn(state, network).length);
  const safeTxHash = (await rpc(state, network, 'eth_call', [
    {
      to: state.safe,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: 'getTransactionHash',
        args: [to, value, data, operation, safeTxGas, 0n, 0n, zeroAddress, zeroAddress, nonce]
      })
    },
    'latest'
  ])) as Hex;
  const tx: StoredTx = {
    network,
    safeTxHash,
    to,
    value: value.toString(),
    data,
    operation,
    safeTxGas: safeTxGas.toString(),
    nonce: nonce.toString(),
    calls,
    multiSendTransactions,
    submissionDate: isoNow(),
    execution: null
  };
  updateState(latest => {
    if (!latest.txs.some(item => item.safeTxHash.toLowerCase() === tx.safeTxHash.toLowerCase()))
      latest.txs.push(tx);
  });
  return tx;
};

const decodedData = (tx: StoredTx) => {
  if (!tx.multiSendTransactions) return null;
  return {
    method: 'multiSend',
    parameters: [
      {
        name: 'transactions',
        type: 'bytes',
        value: tx.multiSendTransactions,
        valueDecoded: tx.calls.map(call => ({
          operation: 0,
          to: call.to,
          value: call.value,
          data: call.data,
          dataDecoded: null
        }))
      }
    ]
  };
};

const txStatus = (tx: StoredTx) =>
  !tx.execution ? 'AWAITING_CONFIRMATIONS' : tx.execution.isSuccessful ? 'SUCCESS' : 'FAILED';

const txServiceTx = (state: SafeState, tx: StoredTx) => {
  const execution = tx.execution;
  return {
    safe: state.safe,
    to: tx.to,
    value: tx.value,
    data: tx.data === '0x' ? null : tx.data,
    operation: tx.operation,
    gasToken: zeroAddress,
    safeTxGas: Number(tx.safeTxGas),
    baseGas: 0,
    gasPrice: '0',
    refundReceiver: zeroAddress,
    nonce: Number(tx.nonce),
    executionDate: execution?.executionDate ?? null,
    submissionDate: tx.submissionDate,
    modified: execution?.executionDate ?? tx.submissionDate,
    blockNumber: execution?.blockNumber ?? null,
    transactionHash: execution?.transactionHash ?? null,
    safeTxHash: tx.safeTxHash,
    proposer: state.owners[0],
    proposedByDelegate: null,
    executor: execution?.executor ?? null,
    isExecuted: !!execution,
    isSuccessful: execution ? execution.isSuccessful : null,
    ethGasPrice: execution?.ethGasPrice ?? null,
    maxFeePerGas: null,
    maxPriorityFeePerGas: null,
    gasUsed: execution?.gasUsed ?? null,
    fee: execution?.fee ?? null,
    payment: execution ? '0' : null,
    origin: '{}',
    dataDecoded: decodedData(tx),
    confirmationsRequired: state.threshold,
    confirmations: (execution?.signers ?? []).map(owner => ({
      owner,
      submissionDate: execution!.executionDate,
      transactionHash: null,
      signature: concat([pad(owner), zeroHash, '0x01']),
      signatureType: 'APPROVED_HASH'
    })),
    trusted: true,
    signatures: execution?.signatures ?? null
  };
};

const safeInfo = async (state: SafeState, network: string) => {
  const code = await rpc(state, network, 'eth_getCode', [state.safe, 'latest']);
  if (typeof code !== 'string' || code === '0x') return null;
  const read = (data: Hex) =>
    rpc(state, network, 'eth_call', [{ to: state.safe, data }, 'latest']) as Promise<string>;
  const [nonce, threshold, owners] = await Promise.all([
    read(encodeFunctionData({ abi: safeAbi, functionName: 'nonce' })),
    read(encodeFunctionData({ abi: safeAbi, functionName: 'getThreshold' })),
    read(encodeFunctionData({ abi: safeAbi, functionName: 'getOwners' }))
  ]);
  return {
    address: state.safe,
    nonce: BigInt(nonce).toString(),
    threshold: Number(BigInt(threshold)),
    owners: decodeOwners(owners),
    masterCopy: SAFE_1_4_1.singleton,
    modules: [],
    fallbackHandler: SAFE_1_4_1.fallbackHandler,
    guard: zeroAddress,
    version: '1.4.1'
  };
};

/** getOwners() as addresses. A dynamic array return is offset, length, then words. */
const decodeOwners = (data: string): Address[] => {
  const words = data.slice(2).match(/.{64}/g) ?? [];
  const count = Number(BigInt(`0x${words[1] ?? '0'}`));
  return words.slice(2, 2 + count).map(word => getAddress(`0x${word.slice(24)}`));
};

const jsonResponse = (status: number, body: unknown) =>
  new Response(body === '' ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }
  });

/** Answers a Safe Transaction Service fetch, or null when the URL is not one. */
export async function answerSafeFetch(url: string, init?: RequestInit): Promise<Response | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const network = txServiceNetwork(parsed);
  if (!network) return null;
  const state = readState();
  if (!state) return jsonResponse(404, '');
  if ((init?.method ?? 'GET').toUpperCase() === 'OPTIONS') return new Response(null, { status: 204 });

  const isThisSafe = (path: string) => {
    try {
      return isAddressEqual(path as Address, state.safe);
    } catch {
      return false;
    }
  };
  const single = parsed.pathname.match(/^\/api\/v1\/multisig-transactions\/(0x[0-9a-fA-F]{64})\/?$/);
  const safePath = parsed.pathname.match(/^\/api\/v1\/safes\/(0x[0-9a-fA-F]{40})\/?$/);
  const atNonce = parsed.pathname.match(/^\/api\/v1\/safes\/(0x[0-9a-fA-F]{40})\/multisig-transactions\/?$/);
  if ((init?.method ?? 'GET').toUpperCase() !== 'GET') {
    state.unmocked.push(maskHex(`${init?.method ?? 'GET'} ${parsed.hostname}${parsed.pathname}`));
    writeState(state);
    return jsonResponse(404, '');
  }
  if (safePath && isThisSafe(safePath[1])) {
    if (state.failSafeInfoOn?.includes(network)) return jsonResponse(500, '');
    const info = await safeInfo(state, network);
    return jsonResponse(info ? 200 : 404, info ?? { detail: 'Not found.' });
  }
  if (atNonce && isThisSafe(atNonce[1])) {
    const nonce = parsed.searchParams.get('nonce');
    const executed = parsed.searchParams.get('executed');
    const results = state.txs
      .filter(tx => tx.network === network)
      .filter(tx => nonce === null || tx.nonce === nonce)
      .filter(tx => executed === null || String(!!tx.execution) === executed)
      .map(tx => txServiceTx(state, tx));
    return jsonResponse(200, { count: results.length, next: null, previous: null, results });
  }
  if (!single) {
    state.unmocked.push(maskHex(`GET ${parsed.hostname}${parsed.pathname}`));
    writeState(state);
    return jsonResponse(404, '');
  }
  const tx = state.txs.find(
    item => item.network === network && item.safeTxHash.toLowerCase() === single[1].toLowerCase()
  );
  return jsonResponse(
    tx ? 200 : 404,
    tx ? txServiceTx(state, tx) : { detail: 'No MultisigTransaction matches the given query.' }
  );
}

const host = async (request: MockSafeHostRequest): Promise<unknown> => {
  const state = readState();
  if (!state) throw new Error('Mock Safe: no Safe is configured');
  switch (request.method) {
    case 'getSafeInfo':
      return {
        safeAddress: state.safe,
        chainId: CHAIN_ID[state.network],
        threshold: state.threshold,
        owners: state.owners,
        isReadOnly: false
      };
    case 'sendTransactions': {
      const on = state.network;
      const { txs: requested, params } = request.params;
      if (requested.length === 0) throw new Error('Mock Safe: no transactions to send');
      const calls = requested.map(tx => ({
        to: getAddress(tx.to),
        value: BigInt(tx.value || 0).toString(),
        data: (tx.data || '0x') as Hex
      }));
      const gas = params?.safeTxGas;
      const safeTxGas = typeof gas === 'number' && Number.isInteger(gas) && gas >= 0 ? BigInt(gas) : 0n;
      const run = lastPropose.then(() => propose(readState() ?? state, on, calls, safeTxGas));
      lastPropose = run.then(
        () => undefined,
        () => undefined
      );
      const tx = await run;
      return { safeTxHash: tx.safeTxHash };
    }
    case 'getTxBySafeTxHash': {
      const current = readState() ?? state;
      const tx = current.txs.find(
        item =>
          item.network === current.network &&
          item.safeTxHash.toLowerCase() === request.params.safeTxHash.toLowerCase()
      );
      if (!tx) throw new Error('Mock Safe: transaction not found');
      return {
        safeAddress: current.safe,
        txId: `multisig_${current.safe}_${tx.safeTxHash}`,
        txStatus: txStatus(tx),
        txHash: tx.execution?.transactionHash ?? null,
        executedAt: tx.execution ? Date.parse(tx.execution.executionDate) : null,
        txData: {
          hexData: tx.data,
          to: { value: tx.to },
          value: tx.value,
          operation: tx.operation,
          dataDecoded: decodedData(tx)
        }
      };
    }
    case 'rpcCall': {
      const { call, params } = request.params;
      if (!RPC_ALLOWLIST.has(call)) {
        state.unmocked.push(`host rpcCall ${call}`);
        writeState(state);
        throw new Error(`Mock Safe: ${call} is not supported`);
      }
      try {
        return (await rpc(state, state.network, call, params)) ?? null;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error';
        throw new Error(`Mock Safe: ${call} failed: ${message.replace(/https?:\/\/\S+/g, 'the fork')}`, {
          cause: error
        });
      }
    }
    default: {
      const method = (request as { method: string }).method;
      state.unmocked.push(`host ${method}`);
      writeState(state);
      throw new Error(`Mock Safe: ${method} is not supported`);
    }
  }
};

/** Installs the Safe host when this origin's session already has a device Safe. */
export function installBrowserSafeHost() {
  if (typeof window === 'undefined' || window.__MOCK_SAFE_HOST__) return;
  if (!readState()) return;
  window.__MOCK_SAFE_HOST__ = host;
  window.__mockSafeAnswerFetch = answerSafeFetch;
}
