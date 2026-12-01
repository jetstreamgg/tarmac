/**
 * The device browser cannot install Playwright's route or Chrome's init-script
 * hook in the page world. The mock build installs this fetch wrapper instead.
 * Rules live in sessionStorage under `__rpcShimConfig`, which a reload keeps.
 */

const CONFIG_KEY = '__rpcShimConfig';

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
  action: 'pass' | 'abort' | 'hold' | 'error' | 'fakeHash';
  code?: number;
  message?: string;
};

type RpcConfig = {
  rules?: SendRule[];
  stubPrices?: boolean;
  failCallIncludes?: string;
  nullReceipts?: boolean;
  dropReceipts?: boolean;
  revertTo?: string;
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
  if (typeof window === 'undefined' || window.__rpcShim?.app) return;

  const orig = window.__rpcShim?.orig ?? window.fetch.bind(window);
  const shim: Shim = {
    installed: true,
    app: true,
    orig,
    sent: [],
    bundles: 0,
    held: [],
    reverted: new Set()
  };

  const origLog = console.log.bind(console);
  console.log = (...args: unknown[]) => {
    if (args[0] === 'extendedMock request:' && args[1] === 'wallet_sendCalls') shim.bundles += 1;
    origLog(...args);
  };

  const answer = (
    request: JsonRpc,
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> | null => {
    const cfg = readConfig();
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
      if (cfg.nullReceipts) return Promise.resolve(json({ jsonrpc: '2.0', id: request.id, result: null }));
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
      shim.sent.push({ to, data: String(tx.data || tx.input || ''), value: String(tx.value || '0x0') });
      const rule = (cfg.rules ?? []).find(item => !item.to || item.to === to.toLowerCase());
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

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const cfg = readConfig();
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
      const replaced = await Promise.all(request.map(item => answer(item, input, init)));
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
    const replaced = await answer(request, input, init);
    return replaced || orig(input, init);
  };

  window.__rpcShim = shim as Window['__rpcShim'];
}
