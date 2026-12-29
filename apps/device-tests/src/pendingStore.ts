import { browser } from '@wdio/globals';
import type { Hash } from 'viem';
import { KEEP_PENDING_BRIDGES_KEY, PAGE_CLOCK_OFFSET_KEY } from '@/test/e2e/utils/mockStorage';

/** The offset the current test asked for. A new Chrome session has to install it again. */
let armedClockOffset: number | undefined;
let clockScriptId: string | undefined;

const PREFIX = 'bridgePending:v1:';

/**
 * Mock builds clear localStorage on every load. This keeps the pending bridges,
 * which is what a reload does for a real wallet. Chrome runs the script before
 * the next document and keeps it for the session, so the script follows the same
 * flag the next test removes. Safari cannot install it, so the mock build reads the flag.
 */
export async function keepPendingBridgesOnLoad() {
  await browser.execute((key: string) => {
    sessionStorage.setItem(key, '1');
  }, KEEP_PENDING_BRIDGES_KEY);
  try {
    await addInitScript(`Storage.prototype.clear = function () {
      let keep = false;
      try { keep = sessionStorage.getItem(${JSON.stringify(KEEP_PENDING_BRIDGES_KEY)}) === '1'; } catch {}
      const prefixes = [${JSON.stringify(PREFIX)}, 'bridgeCctpSwap:v1:', 'bridgeSendIntent:'];
      for (const key of Object.keys(this)) {
        if (keep && (prefixes.some(prefix => key.startsWith(prefix)) || key === 'bridgeSaleIntent:v1')) continue;
        this.removeItem(key);
      }
    };`);
  } catch {
    // Safari has no init-script hook. The flag above is enough.
  }
}

/**
 * From the next load, `Date.now()` and `new Date()` run this far ahead. Timers
 * keep real time. The returned id removes the script; a new Chrome session does
 * not keep it.
 */
const clockSource = (offsetMs: number) => `(() => {
  window.__pageClockInstalled = true;
  const RealDate = Date;
  const offset = ${offsetMs};
  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() { return RealDate.now() + offset; }
  }
  ShiftedDate.parse = RealDate.parse;
  ShiftedDate.UTC = RealDate.UTC;
  globalThis.Date = ShiftedDate;
})();`;

/** Writes the armed offset into the document that is up now. Safari reads it on the next load. */
export async function publishArmedPageClockStorage() {
  if (armedClockOffset == null) return;
  try {
    await browser.execute(
      (key: string, offset: number) => {
        sessionStorage.setItem(key, String(offset));
      },
      PAGE_CLOCK_OFFSET_KEY,
      armedClockOffset
    );
  } catch {
    // No document yet. The init script still covers Chrome.
  }
}

/** Installs the armed offset before the next document. A recovered Chrome session calls this. */
export async function installArmedPageClockScript() {
  if (armedClockOffset == null) return;
  if (clockScriptId) {
    try {
      await removeInitScript(clockScriptId);
    } catch {
      // The session that installed it is already gone.
    }
    clockScriptId = undefined;
  }
  try {
    clockScriptId = await addInitScript(clockSource(armedClockOffset));
  } catch {
    // Safari has no init-script hook. The stored offset is enough.
    clockScriptId = undefined;
  }
}

export async function shiftPageClock(offsetMs: number): Promise<string | undefined> {
  armedClockOffset = offsetMs;
  await publishArmedPageClockStorage();
  await installArmedPageClockScript();
  return clockScriptId;
}

/** The next test keeps real time. A recovered session must not put this offset back. */
export async function clearArmedPageClock() {
  armedClockOffset = undefined;
  const identifier = clockScriptId;
  clockScriptId = undefined;
  if (identifier) {
    try {
      await removeInitScript(identifier);
    } catch {
      // The session that installed it is already gone.
    }
  }
  try {
    await browser.execute((key: string) => sessionStorage.removeItem(key), PAGE_CLOCK_OFFSET_KEY);
  } catch {
    // The page may already be gone.
  }
}

const cdp = async (cmd: string, params: Record<string, unknown>) => {
  const base = `http://${browser.options.hostname}:${browser.options.port}/session/${browser.sessionId}`;
  const paths = ['/goog/cdp/execute', '/chromium/send_command_and_get_result'];
  const errors: string[] = [];
  for (const path of paths) {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd, params })
    });
    if (response.ok) return response.json() as Promise<unknown>;
    errors.push(`${path} ${response.status}: ${await response.text()}`);
  }
  throw new Error(`Chrome DevTools ${cmd} failed. ${errors.join(' | ')}`);
};

const scriptIdentifier = (body: unknown): string | undefined => {
  if (!body || typeof body !== 'object') return undefined;
  const record = body as { identifier?: unknown; value?: { identifier?: unknown } };
  const identifier = record.value?.identifier ?? record.identifier;
  return typeof identifier === 'string' ? identifier : undefined;
};

/** Runs before every document in this session, including the next navigation. */
export async function addInitScript(source: string) {
  return scriptIdentifier(await cdp('Page.addScriptToEvaluateOnNewDocument', { source }));
}

/** Drops a script installed for one recovery load, so later tests wipe storage again. */
export async function removeInitScript(identifier: string) {
  await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}

/** Source tx hashes of the pending bridges to `to`, newest first. */
export async function pendingTxHashes(to: string): Promise<Hash[]> {
  return browser.execute((destination: string) => {
    const entries = Object.keys(localStorage)
      .filter(key => key.startsWith('bridgePending:v1:') && !key.endsWith(':unreadable'))
      .flatMap(key => {
        const parsed = JSON.parse(localStorage.getItem(key) ?? '[]') as {
          to: string;
          txHash?: Hash;
          startedAt: number;
        }[];
        return parsed;
      })
      .filter(entry => entry.to === destination && entry.txHash)
      .sort((a, b) => b.startedAt - a.startedAt);
    return entries.map(entry => entry.txHash as Hash);
  }, to);
}

export async function pendingDepositTxHash(
  to: string,
  known: readonly Hash[] = []
): Promise<Hash | undefined> {
  return (await pendingTxHashes(to)).find(hash => !known.includes(hash));
}

export async function awaitDepositTxHash(to: string, known: readonly Hash[] = []): Promise<Hash> {
  let hash: Hash | undefined;
  await browser.waitUntil(
    async () => {
      hash = await pendingDepositTxHash(to, known);
      return Boolean(hash);
    },
    { timeout: 60_000, interval: 1_000, timeoutMsg: `No pending bridge tx to ${to}` }
  );
  return hash!;
}

export async function poll(check: () => Promise<boolean>, timeout: number, timeoutMsg: string) {
  await browser.waitUntil(
    async () => {
      try {
        return await check();
      } catch {
        return false;
      }
    },
    { timeout, interval: 1_000, timeoutMsg }
  );
}
