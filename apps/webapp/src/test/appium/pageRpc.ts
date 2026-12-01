import { browser } from '@wdio/globals';
import { addInitScript } from './pendingStore';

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
  action: 'pass' | 'abort' | 'hold' | 'error' | 'fakeHash';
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

type RpcConfig = {
  rules: SendRule[];
  stubPrices: boolean;
  failCallIncludes: string;
  nullReceipts: boolean;
  dropReceipts: boolean;
  revertTo: string;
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
      shim.sent.push({ to, data: String(tx.data || tx.input || ''), value: String(tx.value || '0x0') });
      const rules = cfg.rules || [];
      const rule = rules.find(item => !item.to || item.to === to.toLowerCase());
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
let config: RpcConfig = {
  rules: [],
  stubPrices: false,
  failCallIncludes: '',
  nullReceipts: false,
  dropReceipts: false,
  revertTo: ''
};

/** Registers the interceptor for every subsequent document in this session. */
export async function installRpcInitScript() {
  if (initScriptInstalled) return;
  await addInitScript(SHIM_SOURCE);
  initScriptInstalled = true;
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
  config = { ...config, ...patch };
  await publishConfig(JSON.stringify({ ...config, nonce: SESSION_NONCE }));
}

export async function resetRpcShim() {
  await ensureRpcInterceptor();
  config = {
    rules: [],
    stubPrices: false,
    failCallIncludes: '',
    nullReceipts: false,
    dropReceipts: false,
    revertTo: ''
  };
  await publishConfig(null);
  try {
    await browser.execute(() => {
      const shim = window.__rpcShim;
      if (!shim) return;
      shim.sent = [];
      shim.bundles = 0;
      shim.reverted.clear();
      for (const held of shim.held.splice(0)) held.reject(new TypeError('Failed to fetch'));
    });
  } catch {
    // No document to clear yet.
  }
}

export async function setSendRules(rules: SendRule[]) {
  await writeConfig({ rules });
}

export async function setStubPrices(stubPrices: boolean) {
  await writeConfig({ stubPrices });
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
