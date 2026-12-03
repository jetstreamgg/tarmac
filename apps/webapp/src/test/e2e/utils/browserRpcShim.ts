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
  encodeFunctionResult,
  multicall3Abi,
  numberToHex,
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
  /** Answers for one fork's `eth_call`s. `url` is that fork's RPC, matched exactly. */
  callStubs?: { url: string; calls: CallStub[] }[];
  /** Arbitrum fork whose NodeInterface estimate and synthesized ticket receipts this page answers. */
  arbitrumShimUrl?: string;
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
  failUrlHits: number;
};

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
  if (typeof window === 'undefined' || window.__rpcShim?.app) return;

  const orig = window.__rpcShim?.orig ?? window.fetch.bind(window);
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
    failUrlHits: 0
  };

  const origLog = console.log.bind(console);
  console.log = (...args: unknown[]) => {
    if (args[0] === 'extendedMock request:' && args[1] === 'wallet_sendCalls') shim.bundles += 1;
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
    if (Array.isArray(request)) {
      const replaced = await Promise.all(request.map(item => answer(url, item, input, init, false)));
      if (replaced.every(item => item === null)) return orig(input, init);
      const bodies = await Promise.all(
        request.map(async (item, index) => {
          if (replaced[index]) return replaced[index].json();
          const one = await orig(url, { ...init, body: JSON.stringify(item) });
          return one.json();
        })
      );
      return json(bodies);
    }
    const replaced = await answer(url, request, input, init, true);
    return replaced || orig(input, init);
  };

  window.__rpcShim = shim as Window['__rpcShim'];
}
