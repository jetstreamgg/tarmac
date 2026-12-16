/**
 * The device browser cannot install Playwright's route or Chrome's init-script
 * hook in the page world. The mock build installs this fetch wrapper instead.
 * Rules live in sessionStorage under `__rpcShimConfig`, which a reload keeps.
 *
 * `callStubs` answer an `eth_call` on one fork URL, alone or inside a Multicall3
 * aggregate3. Anything not listed still goes to the fork.
 */
import {
  decodeFunctionData,
  encodeErrorResult,
  encodeFunctionResult,
  multicall3Abi,
  numberToHex,
  parseAbi,
  type Address,
  type Hex
} from 'viem';
import {
  answerArbitrum,
  ARBITRUM_SHIM_KEY,
  emptyArbitrumShimState,
  redeemArbitrumElsewhere,
  registerArbitrumRelay,
  setArbitrumTicketTimeout,
  type ArbitrumShimState
} from './arbitrumPageShim';
import { RpcError, type Rpc } from './rpcShim';

const CONFIG_KEY = '__rpcShimConfig';
const ARBITRUM_RECEIPTS_KEY = '__arbitrumReceipts';

const PRICES = [
  {
    underlying_address: '0x0000000000000000000000000000000000000000',
    underlying_symbol: 'WETH',
    price: '2500',
    datetime: '2026-01-01T00:00:00.000Z',
    source: 'e2e'
  }
];

type SendRule = {
  to?: string;
  /** Calldata prefix, matched case-insensitively. Unset matches every send to `to`. */
  dataPrefix?: string;
  /** Calldata prefix this rule skips. An abort then lets an approve through and rejects the action. */
  passDataPrefix?: string;
  action: 'pass' | 'abort' | 'hold' | 'error' | 'fakeHash' | 'swallow';
  code?: number;
  message?: string;
};

type CallStub = { to: string; data: string; result: string };

type RpcConfig = {
  rules?: SendRule[];
  stubPrices?: boolean;
  failCallIncludes?: string;
  nullReceipts?: boolean;
  dropReceipts?: boolean;
  revertTo?: string;
  /** Receipts of sends to this address stay pending. Empty stops holding. */
  holdReceiptsTo?: string;
  /** `eth_getLogs` on this fork whose params include `includes` answer with no logs. */
  emptyLogs?: { url: string; includes: string } | null;
  /** Adds `seconds` to `eth_getBlockBy*` timestamps from this fork. */
  shiftBlockTime?: { url: string; seconds: number } | null;
  /** Fetches whose URL contains this answer 500. Empty stops failing. */
  failUrlIncludes?: string;
  /** Counts `eth_getLogs` whose params include this. Empty stops counting. */
  countLogsIncluding?: string;
  /** Counts `eth_getTransactionReceipt`. Off stops counting. */
  countReceipts?: boolean;
  /** Answers for one fork's `eth_call`s. `url` is that fork's RPC, matched exactly. */
  callStubs?: { url: string; calls: CallStub[] }[];
  /** Arbitrum fork whose NodeInterface estimate and synthesized ticket receipts this page answers. */
  arbitrumShimUrl?: string;
  /**
   * What to do with the batch pre-send `eth_call` (the one that carries a state override).
   * Unset lets the fork answer it. `unsupported` is an RPC that rejects the override.
   */
  batchSimulation?: { action: 'revert'; reason: string } | { action: 'unsupported' } | null;
  /**
   * `personal_sign` / `eth_sign`. `hold` waits until the stored mode changes, so a
   * test can see the signature step before the wallet answers.
   */
  personalSign?: 'hold' | 'sign' | 'reject' | null;
};

type JsonRpc = {
  method?: string;
  id?: unknown;
  params?: unknown[];
};

type HeldSend = {
  resolve: (response: Response | Promise<Response>) => void;
  reject: (error: unknown) => void;
  input: RequestInfo | URL;
  init?: RequestInit;
};

type Shim = {
  installed: boolean;
  app: true;
  orig: typeof fetch;
  sent: { to: string; data: string; value: string }[];
  bundles: number;
  held: HeldSend[];
  reverted: Set<string>;
  /** Hashes of sends whose response the page never received. `pending` while the fork is answering. */
  swallowed: string[];
  /** Send hashes whose receipts stay null while `holdReceiptsTo` is set. */
  heldReceipts: Set<string>;
  /** How many listed reads this page actually answered. */
  stubHits: number;
  logHits: number;
  receiptHits: number;
  /** `receiptHits` when the first counted log was requested, so a later receipt can be told apart. */
  receiptsAtFirstLog?: number;
  failUrlHits: number;
  /** `extendedMock request` methods, in order. A bundle and a sequential send differ only here. */
  walletMethods: string[];
  /** Batch pre-send simulations seen. The state-override `eth_call` is the only one. */
  batchSimulations: number;
};

/** The page copy lives on `window`. Device tests declare their own view of the same field. */
const rpcWindow = () => window as unknown as { __rpcShim?: Shim };

const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

const normalizeUrl = (value: string) => value.trim().replace(/\/+$/, '');

const stubsFor = (url: string, groups: NonNullable<RpcConfig['callStubs']>) => {
  const wanted = normalizeUrl(url);
  return groups.find(group => normalizeUrl(group.url) === wanted)?.calls ?? [];
};

const findStub = (calls: CallStub[], to: string, data: string) => {
  const target = to.toLowerCase();
  const callData = data.toLowerCase();
  return calls.find(item => item.to.toLowerCase() === target && item.data.toLowerCase() === callData)?.result;
};

/** When one leg of an aggregate3 is stubbed, answer every leg and encode the batch. */
async function aggregateAnswer(
  orig: typeof fetch,
  url: string,
  to: string,
  data: string,
  block: unknown,
  calls: CallStub[],
  countHit: () => void
): Promise<Hex | undefined> {
  if (to.toLowerCase() !== MULTICALL3.toLowerCase()) return undefined;
  let inner: readonly { target: Address; callData: Hex }[];
  try {
    const decoded = decodeFunctionData({ abi: multicall3Abi, data: data as Hex });
    if (decoded.functionName !== 'aggregate3') return undefined;
    inner = decoded.args[0];
  } catch {
    return undefined;
  }
  if (!inner.some(call => findStub(calls, call.target, call.callData))) return undefined;
  const results = await Promise.all(
    inner.map(async call => {
      const answered = findStub(calls, call.target, call.callData);
      if (answered) {
        countHit();
        return { success: true, returnData: answered as Hex };
      }
      try {
        const response = await orig(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'eth_call',
            params: [{ to: call.target, data: call.callData }, block ?? 'latest']
          })
        });
        const body = (await response.json()) as { result?: string; error?: { data?: unknown } };
        if (body.error || typeof body.result !== 'string') {
          const revert = body.error?.data;
          return { success: false as const, returnData: (typeof revert === 'string' ? revert : '0x') as Hex };
        }
        return { success: true as const, returnData: body.result as Hex };
      } catch {
        return { success: false as const, returnData: '0x' as Hex };
      }
    })
  );
  return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: results });
}

const BATCH_SIMULATION_ABI = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Call3Value { address target; bool allowFailure; uint256 value; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
  'function aggregate3Value(Call3Value[] calls) payable returns (Result[] returnData)',
  'error Error(string)'
]);

/** The batch pre-send call is the only `eth_call` that carries a state override. */
const isBatchSimulation = (request: JsonRpc) => {
  const override = request.params?.[2];
  return typeof override === 'object' && override !== null;
};

/**
 * A simulated revert comes back as a successful multicall whose sub-calls each
 * report the reason. An error on the call itself would mean the RPC ignored the override.
 */
const revertedBatchResult = (request: JsonRpc, reason: string): Hex | undefined => {
  const tx = request.params?.[0] as { data?: string } | undefined;
  if (!tx?.data) return undefined;
  try {
    const decoded = decodeFunctionData({ abi: BATCH_SIMULATION_ABI, data: tx.data as Hex });
    if (decoded.functionName !== 'aggregate3' && decoded.functionName !== 'aggregate3Value') return undefined;
    const revert = encodeErrorResult({ abi: BATCH_SIMULATION_ABI, errorName: 'Error', args: [reason] });
    return encodeFunctionResult({
      abi: BATCH_SIMULATION_ABI,
      functionName: decoded.functionName,
      result: decoded.args[0].map(() => ({ success: false, returnData: revert }))
    });
  } catch {
    return undefined;
  }
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

const readConfig = (): RpcConfig => {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(CONFIG_KEY) || '{}') as RpcConfig;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

/** Patches `window.fetch` so Appium can fail or hold the mock wallet's RPC calls. */
export function installBrowserRpcShim() {
  if (typeof window === 'undefined' || rpcWindow().__rpcShim?.app) return;

  const orig = rpcWindow().__rpcShim?.orig ?? window.fetch.bind(window);
  // Ticket answers read and write one state blob. Overlapping quotes must not drop each other's record.
  let arbitrumChain: Promise<unknown> = Promise.resolve();
  const arbitrumTurn = <T>(run: () => Promise<T>) => {
    const next = arbitrumChain.then(run, run);
    arbitrumChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };
  const readArbitrumState = (): ArbitrumShimState => {
    try {
      const raw = sessionStorage.getItem(ARBITRUM_SHIM_KEY);
      return raw ? (JSON.parse(raw) as ArbitrumShimState) : emptyArbitrumShimState();
    } catch {
      return emptyArbitrumShimState();
    }
  };
  const writeArbitrumState = (state: ArbitrumShimState) => {
    sessionStorage.setItem(ARBITRUM_SHIM_KEY, JSON.stringify(state));
  };
  const arbitrumFork =
    (url: string): Rpc =>
    async (method, params) => {
      const response = await orig(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      const parsed = (await response.json()) as {
        result?: unknown;
        error?: { message?: string; data?: Hex };
      };
      if (parsed.error) {
        const message = String(parsed.error.message || 'fork request failed').replace(
          /https?:\/\/\S+/g,
          'the fork'
        );
        throw new RpcError(message, parsed.error.data ?? '0x');
      }
      return parsed.result;
    };
  const shim: Shim = {
    installed: true,
    app: true,
    orig,
    sent: [],
    bundles: 0,
    held: [],
    reverted: new Set(),
    swallowed: [],
    heldReceipts: new Set(),
    stubHits: 0,
    logHits: 0,
    receiptHits: 0,
    failUrlHits: 0,
    walletMethods: [],
    batchSimulations: 0
  };

  const origLog = console.log.bind(console);
  console.log = (...args: unknown[]) => {
    if (args[0] === 'extendedMock request:' && typeof args[1] === 'string') {
      shim.walletMethods.push(args[1]);
      if (args[1] === 'wallet_sendCalls') shim.bundles += 1;
    }
    origLog(...args);
  };

  const answer = async (
    url: string,
    request: JsonRpc,
    input: RequestInfo | URL,
    init: RequestInit | undefined,
    solo: boolean
  ): Promise<Response | null> => {
    const cfg = readConfig();
    if (
      (request.method === 'eth_sign' || request.method === 'personal_sign') &&
      (cfg.personalSign === 'hold' || cfg.personalSign === 'sign' || cfg.personalSign === 'reject')
    ) {
      const deadline = Date.now() + 90_000;
      let mode = cfg.personalSign;
      while (mode === 'hold' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
        mode = readConfig().personalSign ?? 'hold';
      }
      if (mode === 'sign') {
        return json({ jsonrpc: '2.0', id: request.id, result: `0x${'ab'.repeat(65)}` });
      }
      return json({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: 4001, message: 'User rejected the request.' }
      });
    }
    const forward = async () => {
      try {
        return await orig(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request)
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'fork request failed';
        throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
      }
    };
    const onArbitrumShim = cfg.arbitrumShimUrl && normalizeUrl(url) === normalizeUrl(cfg.arbitrumShimUrl);
    if (onArbitrumShim && cfg.arbitrumShimUrl) {
      const forkUrl = cfg.arbitrumShimUrl;
      const answered = await arbitrumTurn(async () => {
        const state = readArbitrumState();
        const result = await answerArbitrum(state, request, arbitrumFork(forkUrl));
        writeArbitrumState(state);
        return result;
      });
      if (answered) return json({ jsonrpc: '2.0', id: request.id, ...answered });
      // A Safe deposit publishes its ticket receipt here. The ticket state above is the wallet's.
      if (request.method === 'eth_getTransactionReceipt') {
        const hash = String(request.params?.[0] ?? '').toLowerCase();
        try {
          const stored = JSON.parse(sessionStorage.getItem(ARBITRUM_RECEIPTS_KEY) || '{}') as Record<
            string,
            unknown
          >;
          if (stored[hash]) return json({ jsonrpc: '2.0', id: request.id, result: stored[hash] });
        } catch {
          // A bad receipt store leaves the read to the fork.
        }
      }
    }
    if (
      request.method === 'eth_getLogs' &&
      cfg.countLogsIncluding &&
      JSON.stringify(request.params ?? '')
        .toLowerCase()
        .includes(cfg.countLogsIncluding.toLowerCase())
    ) {
      if (shim.logHits === 0) shim.receiptsAtFirstLog = shim.receiptHits;
      shim.logHits += 1;
    }
    if (
      request.method === 'eth_getLogs' &&
      cfg.emptyLogs &&
      (cfg.emptyLogs.url === '*' || normalizeUrl(url) === normalizeUrl(cfg.emptyLogs.url)) &&
      JSON.stringify(request.params ?? '')
        .toLowerCase()
        .includes(cfg.emptyLogs.includes.toLowerCase())
    ) {
      return json({ jsonrpc: '2.0', id: request.id, result: [] });
    }
    if (
      (request.method === 'eth_getBlockByNumber' || request.method === 'eth_getBlockByHash') &&
      cfg.shiftBlockTime &&
      normalizeUrl(url) === normalizeUrl(cfg.shiftBlockTime.url)
    ) {
      const response = await forward();
      const parsed = (await response.json()) as { result?: { timestamp?: string } | null };
      const timestamp = parsed.result?.timestamp;
      if (timestamp) {
        const shifted = BigInt(timestamp) + BigInt(cfg.shiftBlockTime.seconds);
        parsed.result = { ...parsed.result, timestamp: numberToHex(shifted) };
      }
      return json({ ...parsed, id: request.id });
    }
    if (request.method === 'eth_call' && isBatchSimulation(request)) {
      shim.batchSimulations += 1;
      if (cfg.batchSimulation?.action === 'unsupported') {
        return json({
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32602, message: 'invalid params' }
        });
      }
      if (cfg.batchSimulation?.action === 'revert') {
        const result = revertedBatchResult(request, cfg.batchSimulation.reason);
        if (result) return json({ jsonrpc: '2.0', id: request.id, result });
      }
    }
    if (request.method === 'eth_call' && cfg.callStubs?.length) {
      const tx = (request.params?.[0] ?? {}) as { to?: string; data?: string; input?: string };
      const data = tx.data || tx.input;
      const calls = tx.to && data ? stubsFor(url, cfg.callStubs) : [];
      if (tx.to && data && calls.length) {
        const direct = findStub(calls, tx.to, data);
        if (direct) {
          shim.stubHits += 1;
          return json({ jsonrpc: '2.0', id: request.id, result: direct });
        }
        const aggregated = await aggregateAnswer(orig, url, tx.to, data, request.params?.[1], calls, () => {
          shim.stubHits += 1;
        });
        if (aggregated) return json({ jsonrpc: '2.0', id: request.id, result: aggregated });
      }
    }
    if (request.method === 'eth_call' && cfg.failCallIncludes) {
      const params = request.params?.[0] as { data?: string } | undefined;
      const data = String(params?.data ?? '').toLowerCase();
      if (data.includes(String(cfg.failCallIncludes).toLowerCase())) {
        return Promise.resolve(
          json({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'e2e: read failed' } })
        );
      }
    }
    if (request.method === 'eth_getTransactionReceipt') {
      const hash = String(request.params?.[0] ?? '').toLowerCase();
      if (cfg.dropReceipts) return new Promise(() => undefined);
      if (cfg.holdReceiptsTo && shim.heldReceipts.has(hash)) {
        return Promise.resolve(json({ jsonrpc: '2.0', id: request.id, result: null }));
      }
      // A batched receipt read is left alone: the app polls those beside other calls.
      if (cfg.nullReceipts && solo)
        return Promise.resolve(json({ jsonrpc: '2.0', id: request.id, result: null }));
      if (shim.reverted.has(hash)) {
        return orig(input, init).then(async response => {
          const parsed = (await response.clone().json()) as {
            result?: { status?: string; logs?: unknown[] };
          };
          if (!parsed.result) return response;
          return json({ ...parsed, result: { ...parsed.result, status: '0x0', logs: [] } });
        });
      }
    }
    if (request.method === 'eth_sendTransaction') {
      const tx = (request.params?.[0] ?? {}) as {
        to?: string;
        data?: string;
        input?: string;
        value?: string;
      };
      const to = String(tx.to || '');
      const data = String(tx.data || tx.input || '');
      shim.sent.push({ to, data, value: String(tx.value || '0x0') });
      const rule = (cfg.rules ?? []).find(item => {
        if (item.to && item.to !== to.toLowerCase()) return false;
        if (item.dataPrefix && !data.toLowerCase().startsWith(item.dataPrefix.toLowerCase())) return false;
        if (item.passDataPrefix && data.toLowerCase().startsWith(item.passDataPrefix.toLowerCase()))
          return false;
        return true;
      });
      if (rule?.action === 'abort') return Promise.reject(new TypeError('Failed to fetch'));
      if (rule?.action === 'error') {
        return Promise.resolve(
          json({
            jsonrpc: '2.0',
            id: request.id,
            error: {
              code: rule.code == null ? 4001 : rule.code,
              message: rule.message || 'User rejected the request.'
            }
          })
        );
      }
      if (rule?.action === 'fakeHash') {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        const result = '0x' + [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
        return Promise.resolve(json({ jsonrpc: '2.0', id: request.id, result }));
      }
      if (rule?.action === 'hold') {
        return new Promise((resolve, reject) => {
          shim.held.push({ resolve, reject, input, init });
        });
      }
      if (rule?.action === 'swallow') {
        // The fork mines it. The page never hears the hash, as a reload mid-send would.
        if (shim.swallowed.length > 0) {
          return json({
            jsonrpc: '2.0',
            id: request.id,
            error: { code: 4001, message: 'dropped' }
          });
        }
        shim.swallowed.push('pending');
        const response = await forward();
        const parsed = (await response.json()) as { result?: unknown };
        if (typeof parsed.result === 'string') shim.swallowed[0] = parsed.result;
        return new Promise(() => undefined);
      }
      if (cfg.holdReceiptsTo && to.toLowerCase() === cfg.holdReceiptsTo.toLowerCase()) {
        const response = await forward();
        const parsed = (await response.clone().json()) as { result?: unknown };
        if (typeof parsed.result === 'string') shim.heldReceipts.add(parsed.result.toLowerCase());
        return response;
      }
      if (cfg.revertTo && to.toLowerCase() === String(cfg.revertTo).toLowerCase()) {
        return orig(input, init).then(async response => {
          const parsed = (await response.clone().json()) as { result?: unknown };
          if (typeof parsed.result === 'string') shim.reverted.add(parsed.result.toLowerCase());
          return response;
        });
      }
    }
    return null;
  };

  window.__arbitrumShimApi = {
    redeemElsewhere: ticketId =>
      arbitrumTurn(async () => {
        const forkUrl = readConfig().arbitrumShimUrl;
        if (!forkUrl) throw new Error('Arbitrum shim has no fork');
        const state = readArbitrumState();
        const minted = await redeemArbitrumElsewhere(state, ticketId as Hex, arbitrumFork(forkUrl));
        writeArbitrumState(state);
        return minted;
      }),
    setTicketTimeout: (ticketId, seconds) =>
      arbitrumTurn(async () => {
        const state = readArbitrumState();
        setArbitrumTicketTimeout(state, ticketId as Hex, seconds);
        writeArbitrumState(state);
      }),
    readSeen: () => readArbitrumState().seen,
    registerRelay: body =>
      arbitrumTurn(async () => {
        const state = readArbitrumState();
        registerArbitrumRelay(state, JSON.parse(body));
        writeArbitrumState(state);
      })
  };

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const safeFetch = window.__mockSafeAnswerFetch;
    if (safeFetch) {
      const answered = await safeFetch(url, init);
      if (answered) return answered;
    }
    const cfg = readConfig();
    if (cfg.failUrlIncludes && url.includes(cfg.failUrlIncludes)) {
      shim.failUrlHits += 1;
      return new Response('', { status: 500 });
    }
    if (cfg.stubPrices && url.includes('/prices/')) return json(PRICES);
    let body = typeof init?.body === 'string' ? init.body : '';
    if (!body && input instanceof Request) {
      try {
        body = await input.clone().text();
      } catch {
        body = '';
      }
    }
    let request: JsonRpc | JsonRpc[] | undefined;
    try {
      request = body ? (JSON.parse(body) as JsonRpc | JsonRpc[]) : undefined;
    } catch {
      request = undefined;
    }
    if (!request) return orig(input, init);
    const countReceipt = (item: JsonRpc) => {
      if (readConfig().countReceipts && item.method === 'eth_getTransactionReceipt') shim.receiptHits += 1;
    };
    if (Array.isArray(request)) {
      const replaced = await Promise.all(request.map(item => answer(url, item, input, init, false)));
      if (replaced.every(item => item === null)) {
        const response = await orig(input, init);
        request.forEach(countReceipt);
        return response;
      }
      const bodies = await Promise.all(
        request.map(async (item, index) => {
          if (replaced[index]) return replaced[index].json();
          const one = await orig(url, { ...init, body: JSON.stringify(item) });
          countReceipt(item);
          return one.json();
        })
      );
      return json(bodies);
    }
    const replaced = await answer(url, request, input, init, true);
    if (replaced) return replaced;
    const response = await orig(input, init);
    countReceipt(request);
    return response;
  };

  rpcWindow().__rpcShim = shim;
}

/** The stake page reads delegates, reward farms, and liquidation barks from the indexer. */
export const STAKE_INDEXER_KEY = '__STAKE_INDEXER_ANSWERS__';

export type StakeIndexerAnswers = {
  rewards?: { address: string }[];
  delegates?: {
    address: string;
    blockTimestamp: string;
    ownerAddress: string;
    delegators: number;
    totalDelegated: string;
  }[];
  stakingUrns?: unknown[];
};

/**
 * Answers stake indexer queries from sessionStorage. The device origin is
 * 127.0.0.1, which the indexer refuses, and a reload drops any fetch wrapper
 * installed after the page has booted. The mock build installs this one.
 */
export function installStakeIndexerShim() {
  if (typeof window === 'undefined') return;
  const view = window as Window & { __stakeIndexerShim?: boolean };
  if (view.__stakeIndexerShim) return;
  view.__stakeIndexerShim = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = request?.url ?? (typeof input === 'string' ? input : input instanceof URL ? input.href : '');
    if (!url.includes('/indexer/')) return original(input, init);
    let body = typeof init?.body === 'string' ? init.body : '';
    if (!body && request) {
      try {
        body = await request.clone().text();
      } catch {
        body = '';
      }
    }
    const answers = readStakeAnswers();
    if (answers && body.includes('rewards: Reward(') && answers.rewards) {
      return json({ data: { rewards: answers.rewards } });
    }
    if (answers && body.includes('delegates: Delegate') && answers.delegates) {
      const listed = body.includes('delegations(') ? [] : answers.delegates;
      return json({ data: { delegates: listed } });
    }
    if (answers && body.includes('StakingUrn(') && answers.stakingUrns) {
      return json({ data: { stakingUrns: answers.stakingUrns } });
    }
    return original(input, init);
  };
}

/**
 * Withdraw tests report this much vault liquidity. Morpho's live figure is what
 * gates Review, and a fully lent-out vault leaves it at zero.
 */
export const MORPHO_LIQUIDITY_KEY = '__MORPHO_VAULT_LIQUIDITY__';
/** 1e12 base units, the figure Playwright reports so a withdraw can clear Review. */
export const AMPLE_VAULT_LIQUIDITY = '1000000000000';

/**
 * Rewrites Morpho `VaultMarketData` liquidity from sessionStorage. The device
 * page cannot route the API the way Playwright does, and a reload drops a
 * wrapper installed after boot. The mock build installs this one.
 */
export function installMorphoLiquidityShim() {
  if (typeof window === 'undefined') return;
  const view = window as Window & { __morphoLiquidityShim?: boolean };
  if (view.__morphoLiquidityShim) return;
  view.__morphoLiquidityShim = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = request?.url ?? (typeof input === 'string' ? input : input instanceof URL ? input.href : '');
    if (!url.includes('api.morpho.org/graphql')) return original(input, init);
    let body = typeof init?.body === 'string' ? init.body : '';
    if (!body && request) {
      try {
        body = await request.clone().text();
      } catch {
        body = '';
      }
    }
    const liquidity = readMorphoLiquidity();
    if (!liquidity || !body.includes('VaultMarketData')) return original(input, init);
    const response = await original(input, init);
    try {
      const parsed = (await response.clone().json()) as {
        data?: { vaultV2ByAddress?: { liquidity?: string } | null };
      };
      if (parsed?.data?.vaultV2ByAddress) {
        parsed.data.vaultV2ByAddress.liquidity = liquidity;
        return json(parsed);
      }
    } catch {
      // The live body is not the market query. Hand it back unchanged.
    }
    return response;
  };
}

const readMorphoLiquidity = (): string | null => {
  try {
    const raw = sessionStorage.getItem(MORPHO_LIQUIDITY_KEY);
    return raw && /^\d+$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
};

const readStakeAnswers = (): StakeIndexerAnswers | null => {
  try {
    const raw = sessionStorage.getItem(STAKE_INDEXER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StakeIndexerAnswers;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};
