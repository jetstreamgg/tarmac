import { browser } from '@wdio/globals';
import type { Hash } from 'viem';

const PREFIX = 'bridgePending:v1:';

/**
 * Mock builds clear localStorage on every load. This keeps the pending bridges,
 * which is what a reload does for a real wallet. Chromedriver runs the script
 * before the next document.
 */
export async function keepPendingBridgesOnLoad() {
  await addInitScript(`Storage.prototype.clear = function () {
    for (const key of Object.keys(this)) if (!key.startsWith(${JSON.stringify(PREFIX)})) this.removeItem(key);
  };`);
}

/** From the next load, `Date.now()` and `new Date()` run this far ahead. Timers keep real time. */
export async function shiftPageClock(offsetMs: number) {
  await addInitScript(`(() => {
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
  })();`);
}

/** Runs before every document in this session, including the next navigation. */
export async function addInitScript(source: string) {
  const base = `http://${browser.options.hostname}:${browser.options.port}/session/${browser.sessionId}`;
  const body = JSON.stringify({ cmd: 'Page.addScriptToEvaluateOnNewDocument', params: { source } });
  // Chromedriver answers the first. Appium proxies it for a Chrome session.
  const paths = ['/goog/cdp/execute', '/chromium/send_command_and_get_result'];
  const errors: string[] = [];
  for (const path of paths) {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body
    });
    if (response.ok) return;
    errors.push(`${path} ${response.status}: ${await response.text()}`);
  }
  throw new Error(`Could not install an init script. ${errors.join(' | ')}`);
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
