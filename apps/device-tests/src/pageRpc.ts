import { browser } from '@wdio/globals';
import { addInitScript, removeInitScript } from './pendingStore';

/**
 * The mock wallet's viem client calls `fetch` on the Tenderly RPC. Playwright
 * intercepts that with `page.route`. Device Chrome cannot, so the same decisions
 * run inside the page, in front of `window.fetch`.
 *
 * The interceptor is installed before every document. Its rules live in
 * sessionStorage, which a navigation keeps and the mock wallet does not clear.
 */
export type SendRecord = { to: string; data: string; value: string };

export type SendRule = {
  /** Lowercase contract the send is addressed to. Unset matches every send. */
  to?: string;
  /** Calldata prefix. Unset matches every send to `to`. */
  dataPrefix?: string;
  /** Calldata prefix this rule skips. An abort then lets an approve through and rejects the action. */
  passDataPrefix?: string;
  action: 'pass' | 'abort' | 'hold' | 'error' | 'fakeHash' | 'swallow';
  code?: number;
  message?: string;
};

type HeldSend = {
  resolve: (response: Response | Promise<Response>) => void;
  reject: (error: unknown) => void;
  input: RequestInfo | URL;
  init?: RequestInit;
};

type RpcShim = {
  installed: boolean;
  /** Set when the mock build installed the wrapper. A CDP copy does not set it. */
  app?: true;
  orig: typeof fetch;
  sent: SendRecord[];
  bundles: number;
  rules: SendRule[];
  held: HeldSend[];
  reverted: Set<string>;
  stubPrices: boolean;
  failCallIncludes: string;
  nullReceipts: boolean;
  dropReceipts: boolean;
  revertTo: string;
  /** How many listed reads the page wrapper answered. */
  stubHits?: number;
  swallowed?: string[];
  heldReceipts?: Set<string>;
  logHits?: number;
  receiptHits?: number;
  receiptsAtFirstLog?: number;
  failUrlHits?: number;
  /** `extendedMock request` methods, in order. */
  walletMethods?: string[];
  /** Batch pre-send simulations seen. */
  batchSimulations?: number;
};

declare global {
  interface Window {
    __rpcShim?: RpcShim;
  }
}

const PRICES = [
  {
    underlying_address: '0x0000000000000000000000000000000000000000',
    underlying_symbol: 'WETH',
    price: '2500',
    datetime: '2026-01-01T00:00:00.000Z',
    source: 'e2e'
  }
];

const CONFIG_KEY = '__rpcShimConfig';
/** One worker, one Chrome profile. A new session must ignore the previous run's storage. */
const SESSION_NONCE = `${Date.now()}-${Math.random().toString(16).slice(2)}`;

/** One `eth_call` answer. `to` and `data` are matched case-insensitively, in full. */
export type CallStub = { to: string; data: string; result: string };

type RpcConfig = {
  rules: SendRule[];
  stubPrices: boolean;
  failCallIncludes: string;
  nullReceipts: boolean;
  dropReceipts: boolean;
  revertTo: string;
  holdReceiptsTo: string;
  emptyLogs: { url: string; includes: string } | null;
  shiftBlockTime: { url: string; seconds: number } | null;
  failUrlIncludes: string;
  countLogsIncluding: string;
  countReceipts: boolean;
  /** Answers for one fork RPC. The mock-build wrapper applies them; the CDP copy does not. */
  callStubs: { url: string; calls: CallStub[] }[];
  /** Arbitrum fork URL whose ticket estimates and synthesized receipts the page shim answers. */
  arbitrumShimUrl: string;
  /** Answer for the batch pre-send simulation. Null lets the fork run it. */
  batchSimulation: { action: 'revert'; reason: string } | { action: 'unsupported' } | null;
  /** `hold` waits until this changes. Unset lets `eth_sign` reach the fork. */
  personalSign: 'hold' | 'sign' | 'reject' | null;
};

/**
 * Installed before every document. A navigation would otherwise drop a
 * `window.fetch` patch, and the mock wallet clears localStorage, so the rules
 * live in sessionStorage and are read on each request.
 */
const SHIM_SOURCE = `(() => {
  if (window.__rpcShim && window.__rpcShim.installed) return;
  const prices = ${JSON.stringify(PRICES)};
  const orig = window.fetch.bind(window);
  const shim = {
    installed: true,
    orig,
    sent: [],
    bundles: 0,
    held: [],
    reverted: new Set()
  };
  window.__rpcShim = shim;
  const origLog = console.log.bind(console);
  console.log = (...args) => {
    if (args[0] === 'extendedMock request:' && args[1] === 'wallet_sendCalls') shim.bundles += 1;
    origLog(...args);
  };
  const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const readConfig = () => {
    try {
      return JSON.parse(sessionStorage.getItem(${JSON.stringify(CONFIG_KEY)}) || '{}');
    } catch { return {}; }
  };
  const answer = (request, input, init) => {
    const cfg = readConfig();
    if ((request.method === 'eth_sign' || request.method === 'personal_sign') && (cfg.personalSign === 'hold' || cfg.personalSign === 'sign' || cfg.personalSign === 'reject')) {
      const signResult = '0x' + 'ab'.repeat(65);
      const finish = mode => mode === 'sign'
        ? json({ jsonrpc: '2.0', id: request.id, result: signResult })
        : json({ jsonrpc: '2.0', id: request.id, error: { code: 4001, message: 'User rejected the request.' } });
      if (cfg.personalSign !== 'hold') return Promise.resolve(finish(cfg.personalSign));
      return new Promise(resolve => {
        const started = Date.now();
        const tick = () => {
          const mode = readConfig().personalSign;
          if (mode === 'sign' || mode === 'reject') { resolve(finish(mode)); return; }
          if (Date.now() - started > 90000) { resolve(finish('reject')); return; }
          setTimeout(tick, 50);
        };
        tick();
      });
    }
    if (request.method === 'eth_call' && cfg.failCallIncludes) {
      const data = String((request.params && request.params[0] && request.params[0].data) || '').toLowerCase();
      if (data.includes(String(cfg.failCallIncludes).toLowerCase())) {
        return Promise.resolve(json({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'e2e: read failed' } }));
      }
    }
    if (request.method === 'eth_getTransactionReceipt') {
      const hash = String((request.params && request.params[0]) || '').toLowerCase();
      if (cfg.dropReceipts) return new Promise(() => undefined);
      if (cfg.nullReceipts) return Promise.resolve(json({ jsonrpc: '2.0', id: request.id, result: null }));
      if (shim.reverted.has(hash)) {
        return orig(input, init).then(async response => {
          const parsed = await response.clone().json();
          if (!parsed.result) return response;
          return json({ ...parsed, result: { ...parsed.result, status: '0x0', logs: [] } });
        });
      }
    }
    if (request.method === 'eth_sendTransaction') {
      const tx = (request.params && request.params[0]) || {};
      const to = String(tx.to || '');
      const data = String(tx.data || tx.input || '').toLowerCase();
      shim.sent.push({ to, data: String(tx.data || tx.input || ''), value: String(tx.value || '0x0') });
      const rules = cfg.rules || [];
      const rule = rules.find(item => {
        if (item.to && item.to !== to.toLowerCase()) return false;
        if (item.passDataPrefix && data.startsWith(String(item.passDataPrefix).toLowerCase())) return false;
        return true;
      });
      if (rule && rule.action === 'abort') return Promise.reject(new TypeError('Failed to fetch'));
      if (rule && rule.action === 'error') {
        return Promise.resolve(json({ jsonrpc: '2.0', id: request.id, error: { code: rule.code == null ? 4001 : rule.code, message: rule.message || 'User rejected the request.' } }));
      }
      if (rule && rule.action === 'fakeHash') {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        const result = '0x' + [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
        return Promise.resolve(json({ jsonrpc: '2.0', id: request.id, result }));
      }
      if (rule && rule.action === 'hold') {
        return new Promise((resolve, reject) => { shim.held.push({ resolve, reject, input, init }); });
      }
      if (cfg.revertTo && to.toLowerCase() === String(cfg.revertTo).toLowerCase()) {
        return orig(input, init).then(async response => {
          const parsed = await response.clone().json();
          if (typeof parsed.result === 'string') shim.reverted.add(parsed.result.toLowerCase());
          return response;
        });
      }
    }
    return null;
  };
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const cfg = readConfig();
    if (cfg.stubPrices && url.includes('/prices/')) return json(prices);
    let body = typeof (init && init.body) === 'string' ? init.body : '';
    if (!body && input instanceof Request) {
      try { body = await input.clone().text(); } catch { body = ''; }
    }
    let request;
    try { request = body ? JSON.parse(body) : undefined; } catch { request = undefined; }
    if (!request) return orig(input, init);
    if (Array.isArray(request)) {
      const replaced = await Promise.all(request.map(item => answer(item, input, init)));
      if (replaced.every(item => item === null)) return orig(input, init);
      const bodies = await Promise.all(request.map(async (item, index) => {
        if (replaced[index]) return replaced[index].json();
        const one = await orig(url, { ...(init || {}), body: JSON.stringify(item) });
        return one.json();
      }));
      return json(bodies);
    }
    const replaced = await answer(request, input, init);
    return replaced || orig(input, init);
  };
})();`;

let initScriptInstalled = false;
const emptyConfig = (): RpcConfig => ({
  rules: [],
  stubPrices: false,
  failCallIncludes: '',
  nullReceipts: false,
  dropReceipts: false,
  revertTo: '',
  holdReceiptsTo: '',
  emptyLogs: null,
  shiftBlockTime: null,
  failUrlIncludes: '',
  countLogsIncluding: '',
  countReceipts: false,
  callStubs: [],
  arbitrumShimUrl: '',
  batchSimulation: null,
  personalSign: null
});

let config: RpcConfig = emptyConfig();

type RpcGlobals = {
  /** Shared across module copies. A recovered session reads this, not a stale import. */
  __appiumRpcConfig?: RpcConfig;
  __appiumRpcBootId?: string;
};

const rpcGlobals = () => globalThis as typeof globalThis & RpcGlobals;

const storedConfig = () => rpcGlobals().__appiumRpcConfig ?? config;

const rememberConfig = (next: RpcConfig) => {
  config = next;
  rpcGlobals().__appiumRpcConfig = next;
};

const configIsEmpty = (current: RpcConfig) => JSON.stringify(current) === JSON.stringify(emptyConfig());

const configJson = (current: RpcConfig) => JSON.stringify({ ...current, nonce: SESSION_NONCE });

/**
 * Writes the current rules into sessionStorage before the document fetches.
 * A restarted Chrome would otherwise read the fork's real PSM3 balance.
 */
export function rpcConfigBootSource(): string | undefined {
  const current = storedConfig();
  if (configIsEmpty(current)) return undefined;
  const stored = configJson(current);
  return `try { sessionStorage.setItem(${JSON.stringify(CONFIG_KEY)}, ${JSON.stringify(stored)}); } catch {}`;
}

export function setRpcConfigBootId(id: string | undefined) {
  const globals = rpcGlobals();
  if (id) globals.__appiumRpcBootId = id;
  else delete globals.__appiumRpcBootId;
}

/** The next test publishes its own rules. Drop the copy baked in at recovery. */
async function dropRpcConfigBoot() {
  const id = rpcGlobals().__appiumRpcBootId;
  setRpcConfigBootId(undefined);
  if (!id) return;
  try {
    await removeInitScript(id);
  } catch {
    // The session that installed it is already gone.
  }
}

/** A reloaded Chrome session has none of the scripts installed on the previous one. */
export function resetRpcInitScript() {
  initScriptInstalled = false;
}

/** Registers the interceptor for every subsequent document in this session. */
export async function installRpcInitScript() {
  if (initScriptInstalled) return;
  await addInitScript(SHIM_SOURCE);
  initScriptInstalled = true;
}

/** The rules live in this process. A new Chrome session needs them copied back. */
export async function republishRpcConfig() {
  const current = storedConfig();
  if (configIsEmpty(current)) return;
  await publishConfig(configJson(current));
}

/**
 * Chrome can install the interceptor before the document. Safari cannot, and
 * the mock build already patches `fetch` and reads the same sessionStorage key.
 */
async function ensureRpcInterceptor() {
  try {
    await installRpcInitScript();
  } catch {
    // The page shim is enough. A missing init script must not fail the case.
  }
}

/** Writes the config for this origin. The init script reads it on the next document. */
async function publishConfig(value: string | null) {
  await browser.execute(
    (key: string, stored: string | null) => {
      if (stored === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, stored);
    },
    CONFIG_KEY,
    value
  );
}

async function writeConfig(patch: Partial<RpcConfig>) {
  await ensureRpcInterceptor();
  rememberConfig({ ...storedConfig(), ...patch });
  await publishConfig(configJson(storedConfig()));
}

export async function resetRpcShim() {
  await dropRpcConfigBoot();
  await ensureRpcInterceptor();
  rememberConfig(emptyConfig());
  await publishConfig(null);
  try {
    await browser.execute(() => {
      const shim = window.__rpcShim;
      if (!shim) return;
      shim.sent = [];
      shim.bundles = 0;
      shim.walletMethods = [];
      shim.batchSimulations = 0;
      shim.stubHits = 0;
      shim.logHits = 0;
      shim.receiptHits = 0;
      shim.receiptsAtFirstLog = undefined;
      shim.failUrlHits = 0;
      shim.swallowed = [];
      shim.heldReceipts?.clear();
      shim.reverted.clear();
      for (const held of shim.held.splice(0)) held.reject(new TypeError('Failed to fetch'));
      sessionStorage.removeItem('__arbitrumReceipts');
      sessionStorage.removeItem('__arbitrumShim');
    });
  } catch {
    // No document to clear yet.
  }
}

export async function setSendRules(rules: SendRule[]) {
  await writeConfig({ rules });
}

/** Holds, signs, or rejects the next `eth_sign`. `null` lets the fork answer it. */
export async function setPersonalSign(personalSign: 'hold' | 'sign' | 'reject' | null) {
  await writeConfig({ personalSign });
}

/** How the batch pre-send simulation is answered. `null` lets the fork run it. */
export async function setBatchSimulation(
  batchSimulation: { action: 'revert'; reason: string } | { action: 'unsupported' } | null
) {
  await writeConfig({ batchSimulation });
}

/** Batch pre-send simulations this page has seen. */
export async function batchSimulationCount() {
  return browser.execute(() => window.__rpcShim?.batchSimulations ?? 0);
}

/** Mock-wallet methods this page was asked for, in order. */
export async function walletMethods() {
  return browser.execute(() => window.__rpcShim?.walletMethods ?? []);
}

export async function setStubPrices(stubPrices: boolean) {
  await writeConfig({ stubPrices });
}

/**
 * Answers this page's `eth_call`s on `url` that `calls` lists. The next read sees it;
 * an empty list removes the answers. `url` is the fork RPC and is not included in errors.
 */
export async function setForkCallStubs(url: string, calls: CallStub[]) {
  try {
    await writeConfig({ callStubs: calls.length ? [{ url, calls }] : [] });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const sanitized = message.replace(/https?:\/\/\S+/g, 'the fork');
    if (error instanceof Error) error.message = sanitized;
    throw new Error(sanitized, { cause: error });
  }
}

/** Drops every fork `eth_call` answer. Sends and the other rules stay. */
export async function clearForkCallStubs() {
  await writeConfig({ callStubs: [] });
}

/** Forgets the sends recorded so far. The rules stay, so a later send is the one under test. */
export async function clearSent() {
  await browser.execute(() => {
    const shim = window.__rpcShim;
    if (!shim) return;
    shim.sent = [];
  });
}

/** How many listed reads this page answered. Zero means the stub never matched a fetch. */
export async function stubHitCount() {
  return browser.execute(() => window.__rpcShim?.stubHits ?? 0);
}

/** `eth_call` whose calldata contains `includes` answers with an RPC error. Empty stops failing. */
export async function failCallsIncluding(failCallIncludes: string) {
  await writeConfig({ failCallIncludes });
}

export async function setNullReceipts(nullReceipts: boolean) {
  await writeConfig({ nullReceipts });
}

export async function setDropReceipts(dropReceipts: boolean) {
  await writeConfig({ dropReceipts });
}

const sanitize = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const cleaned = message.replace(/https?:\/\/\S+/g, 'the fork');
  return new Error(cleaned, { cause: error });
};

/** Receipts of sends to this address stay pending. Empty lets them through. */
export async function holdReceiptsTo(to: string) {
  await writeConfig({ holdReceiptsTo: to.toLowerCase() });
  if (!to) {
    await browser.execute(() => window.__rpcShim?.heldReceipts?.clear());
  }
}

/** `eth_getLogs` on `url` that mention `includes` come back empty. An empty include removes it. */
export async function setEmptyLogs(url: string, includes: string) {
  try {
    await writeConfig({ emptyLogs: includes ? { url, includes } : null });
  } catch (error) {
    throw sanitize(error);
  }
}

/** `eth_getBlockBy*` timestamps from `url` move forward by `seconds`. Zero removes the shift. */
export async function setBlockTimestampShift(url: string, seconds: number) {
  try {
    await writeConfig({ shiftBlockTime: seconds ? { url, seconds } : null });
  } catch (error) {
    throw sanitize(error);
  }
}

/**
 * The Arbitrum fork has no NodeInterface. Estimates of a retryable ticket are answered as the
 * aliased gateway's mint, and a receipt published here is the ticket ArbOS never created.
 */
export async function enableArbitrumShim(url: string) {
  try {
    await writeConfig({ arbitrumShimUrl: url });
    await browser.execute(() => {
      sessionStorage.removeItem('__arbitrumReceipts');
      sessionStorage.removeItem('__arbitrumShim');
    });
  } catch (error) {
    throw sanitize(error);
  }
}

/** The page's next receipt read of `hash` on the Arbitrum fork returns this synthesized receipt. */
export async function publishArbitrumReceipt(hash: string, receipt: unknown) {
  await browser.execute(
    (key: string, id: string, body: string) => {
      const current = JSON.parse(sessionStorage.getItem(key) || '{}') as Record<string, unknown>;
      current[id.toLowerCase()] = JSON.parse(body) as unknown;
      sessionStorage.setItem(key, JSON.stringify(current));
    },
    '__arbitrumReceipts',
    hash,
    JSON.stringify(receipt)
  );
}

/** Fetches whose URL contains `fragment` answer 500. Empty stops failing. */
export async function failFetchesIncluding(fragment: string) {
  await writeConfig({ failUrlIncludes: fragment });
}

export async function failUrlHitCount() {
  return browser.execute(() => window.__rpcShim?.failUrlHits ?? 0);
}

/** Counts `eth_getLogs` whose params include `includes`. Empty stops counting. */
export async function countLogsIncluding(includes: string) {
  await writeConfig({ countLogsIncluding: includes });
}

export async function logHitCount() {
  return browser.execute(() => window.__rpcShim?.logHits ?? 0);
}

/** Counts `eth_getTransactionReceipt`. `false` stops counting. */
export async function countReceipts(countReceipts = true) {
  await writeConfig({ countReceipts });
}

export async function receiptHitCount() {
  return browser.execute(() => window.__rpcShim?.receiptHits ?? 0);
}

/** Receipts answered after the first counted log was requested. */
export async function receiptsAfterFirstLog() {
  return browser.execute(() => {
    const shim = window.__rpcShim;
    if (!shim?.logHits || shim.receiptsAtFirstLog == null) return 0;
    return (shim.receiptHits ?? 0) - shim.receiptsAtFirstLog;
  });
}

/** Hashes of swallowed sends. A swallow mines the transaction and hides its hash from the page. */
export async function swallowedSendHashes(): Promise<string[]> {
  const hashes = await browser.execute(() => window.__rpcShim?.swallowed ?? []);
  return hashes.filter(hash => hash.startsWith('0x'));
}

/** Receipts of sends to this address are rewritten as reverted. Empty stops rewriting. */
export async function revertReceiptsTo(to: string) {
  await writeConfig({ revertTo: to.toLowerCase() });
  await browser.execute(() => {
    window.__rpcShim?.reverted.clear();
  });
}

export async function sentTransactions(): Promise<SendRecord[]> {
  const sent = await browser.execute(() => window.__rpcShim?.sent ?? []);
  return sent;
}

export async function bundleCount(): Promise<number> {
  return browser.execute(() => window.__rpcShim?.bundles ?? 0);
}

export async function heldSendCount(): Promise<number> {
  return browser.execute(() => window.__rpcShim?.held.length ?? 0);
}

export async function releaseHeldSends(mode: 'abort' | 'pass') {
  await browser.execute(settled => {
    const shim = window.__rpcShim;
    if (!shim) return;
    for (const held of shim.held.splice(0)) {
      if (settled === 'abort') held.reject(new TypeError('Failed to fetch'));
      else held.resolve(shim.orig(held.input, held.init));
    }
  }, mode);
}
