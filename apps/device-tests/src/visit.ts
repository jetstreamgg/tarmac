import { execFileSync } from 'node:child_process';
import { browser } from '@wdio/globals';
import { KEEP_PENDING_BRIDGES_KEY } from '@/test/e2e/utils/mockStorage';
import { addInitScript, removeInitScript } from './pendingStore';
import { rpcConfigBootSource, setRpcConfigBootId } from './pageRpc';

const errorText = (error: unknown): string => {
  if (error instanceof Error) return `${error.message}\n${errorText(error.cause)}`;
  return error == null ? '' : String(error);
};

/**
 * ChromeDriver says this when the renderer dies and the DevTools socket goes
 * with it. Chrome 113 reports "not connected to DevTools". A newer Chrome
 * reports that the browser closed the connection and it cannot reach the renderer.
 * Safari reports a stuck remote debugger the same way: the atom never returns,
 * and even `1+1` gets no answer. That session cannot continue.
 */
export const isDevtoolsDisconnect = (error: unknown) => {
  const message = errorText(error);
  return (
    message.includes('not connected to DevTools') ||
    message.includes('Unable to receive message from renderer') ||
    message.includes('session deleted as the browser has closed the connection') ||
    message.includes('remote Safari debugger did not respond')
  );
};

type Command = (this: unknown, ...args: unknown[]) => Promise<unknown>;

let lastUrl: string | undefined;
let recovering = false;
let restoredAt = 0;
let recoveryInstalled = false;

const remember = (url: unknown) => {
  if (typeof url !== 'string' || url.length === 0 || url === 'about:blank' || url.startsWith('data:')) return;
  lastUrl = url;
};

const sameDocument = (left: string, right: string) => {
  try {
    const a = new URL(left);
    const b = new URL(right, left);
    return (
      a.origin === b.origin &&
      a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '') &&
      a.search === b.search
    );
  } catch {
    return left === right;
  }
};

/** True when this session was just replaced, so a caller does not start a second one. */
export const chromeWasJustRestored = () => Date.now() - restoredAt < 5_000;

/**
 * A new Chrome session, then the document the test was on. Browser commands
 * retry once they are back. Element commands throw again: the old element id
 * belongs to the dead document, and the caller finds it on the restored page.
 */
const restoreAfterDevtoolsDisconnect = async () => {
  if (recovering) throw new Error('Chrome lost DevTools again after a new session');
  recovering = true;
  const restore = lastUrl;
  const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
  console.warn('The browser lost its debugger. Starting a new session and returning to the page.');
  try {
    await recoverChrome();
    if (restore && !sameDocument(restore, base)) await browser.url(restore);
    restoredAt = Date.now();
  } finally {
    recovering = false;
  }
};

const guard = (retry: boolean) =>
  async function (this: unknown, orig: Command, ...args: unknown[]) {
    const run = () => orig.apply(this, args);
    if (recovering) return run();
    try {
      return await run();
    } catch (error) {
      if (!isDevtoolsDisconnect(error)) throw error;
      await restoreAfterDevtoolsDisconnect();
      if (!retry) throw error;
      return run();
    }
  };

/**
 * Every page command, not only `visit`. A wait that catches the disconnect
 * used to poll the dead session until its timeout; the next test was the
 * first thing that started a new one.
 */
export const installDevtoolsRecovery = async () => {
  if (recoveryInstalled) return;
  recoveryInstalled = true;
  const browserCommands = [
    'url',
    'execute',
    'executeAsync',
    'getUrl',
    'getTitle',
    'refresh',
    'back',
    'pause',
    'keys',
    'getPageSource',
    'switchFrame',
    'getWindowHandles',
    'switchWindow',
    'actions',
    '$',
    '$$'
  ];
  const elementCommands = [
    'click',
    'doubleClick',
    'isDisplayed',
    'isExisting',
    'isEnabled',
    'isClickable',
    'getText',
    'getValue',
    'setValue',
    'clearValue',
    'getAttribute',
    'getProperty',
    'getHTML',
    'waitForDisplayed',
    'waitForExist',
    'waitForEnabled',
    'waitForClickable',
    'scrollIntoView',
    'selectByVisibleText',
    'selectByAttribute',
    'selectByIndex'
  ];
  const required = new Set(['url', 'execute', 'getUrl']);
  // Names are probed at runtime. A session can omit one, and the command list is
  // wider than the typed browser and element command unions.
  const overwrite = browser.overwriteCommand as (
    name: string,
    func: (this: unknown, originalCommand: Command, ...args: unknown[]) => Promise<unknown>,
    options?: { attachToElement?: boolean }
  ) => Promise<void>;
  for (const name of browserCommands) {
    const note =
      name === 'url'
        ? (_result: unknown, args: unknown[]) => remember(args[0])
        : name === 'getUrl'
          ? (result: unknown) => remember(result)
          : undefined;
    try {
      await overwrite(name, async function (this: unknown, orig: Command, ...args: unknown[]) {
        const result = await guard(true).call(this, orig, ...args);
        note?.(result, args);
        return result;
      });
    } catch (error) {
      if (required.has(name)) throw error;
    }
  }
  for (const name of elementCommands) {
    try {
      await overwrite(name, guard(false), { attachToElement: true });
    } catch {
      // This session has no element command by that name.
    }
  }
};

let keepScriptId: string | undefined;

const androidSerial = () => {
  const chosen = process.env.ANDROID_UDID?.trim();
  if (chosen) return chosen;
  const out = execFileSync('adb', ['devices'], { encoding: 'utf8' });
  const serials = out
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.endsWith('\tdevice'))
    .map(line => line.split(/\s+/)[0]);
  if (serials.length === 1) return serials[0];
  throw new Error('adb reverse needs one Android device');
};

/**
 * The next test wipes storage again. A recovered session keeps the keep-flag
 * script until then, so the bridge card survives the reload that follows a crash.
 */
export const dropKeepOnLoad = async () => {
  const identifier = keepScriptId;
  keepScriptId = undefined;
  if (!identifier) return;
  try {
    await removeInitScript(identifier);
  } catch {
    // The session that installed it is already gone.
  }
};

const isIos = () => (process.env.APPIUM_PLATFORM ?? 'android').toLowerCase() === 'ios';

/** Safari has no init-script hook. A missing script must not fail recovery. */
const installIfSupported = async (install: () => Promise<unknown>) => {
  try {
    await install();
  } catch (error) {
    if (!isIos()) throw error;
  }
};

/**
 * ChromeDriver's DevTools socket dies when Android kills the renderer. Safari's
 * remote debugger can stop answering after a navigation. The session never
 * reconnects, so start another one and put the test's page state back before
 * the navigation is retried. `noReset` leaves localStorage, and the keep flag
 * stops the mock build from clearing the card.
 */
export const recoverChrome = async () => {
  if (!isIos()) {
    execFileSync('adb', ['-s', androidSerial(), 'reverse', 'tcp:3000', 'tcp:3000'], { stdio: 'inherit' });
  }
  await browser.reloadSession();
  keepScriptId = undefined;
  const { installRpcInitScript, republishRpcConfig, resetRpcInitScript } = await import('./pageRpc');
  const { installTestAccountScript, republishTestAccount, resetTestAccountScript } =
    await import('./testAccount');
  resetRpcInitScript();
  resetTestAccountScript();
  await installIfSupported(() => installRpcInitScript());
  await installIfSupported(() => installTestAccountScript());
  // The screening mock is read while the document boots. The dead session's
  // sessionStorage did not survive, so the script puts the armed mock back first.
  const { resetComplianceBootScript, installComplianceBootScript } = await import('./complianceGate');
  resetComplianceBootScript();
  await installIfSupported(() => installComplianceBootScript());
  // The page clock is read while the document boots. The dead session's script
  // did not survive, so put the armed offset back before the first load.
  const { installArmedPageClockScript, publishArmedPageClockStorage } = await import('./pendingStore');
  await installArmedPageClockScript();
  await installIfSupported(async () => {
    keepScriptId = await addInitScript(
      `try { sessionStorage.setItem(${JSON.stringify(KEEP_PENDING_BRIDGES_KEY)}, '1'); } catch {}`
    );
  });
  // Before the first document. Republish runs after that load, which is too late
  // for a gate read the page makes while it boots.
  const boot = rpcConfigBootSource();
  if (boot) {
    await installIfSupported(async () => {
      setRpcConfigBootId(await addInitScript(boot));
    });
  }
  const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
  try {
    await browser.url(base);
  } catch (error) {
    if (!isDevtoolsDisconnect(error)) throw error;
    throw new Error('The browser lost its debugger again after a new session', { cause: error });
  }
  await republishTestAccount();
  await republishRpcConfig();
  await publishArmedPageClockStorage();
};

/** `browser.url`, and a new Chrome session when the last one lost DevTools. */
export const visit = async (url: string) => {
  try {
    await browser.url(url);
  } catch (error) {
    if (!isDevtoolsDisconnect(error)) throw error;
    console.warn('The browser lost its debugger. Starting a new session and retrying the navigation.');
    await recoverChrome();
    await browser.url(url);
  }
};
