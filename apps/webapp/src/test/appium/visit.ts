import { execFileSync } from 'node:child_process';
import { browser } from '@wdio/globals';
import { KEEP_PENDING_BRIDGES_KEY } from '../e2e/utils/mockStorage';
import { addInitScript, removeInitScript } from './pendingStore';
import { rpcConfigBootSource, setRpcConfigBootId } from './pageRpc';

export const isDevtoolsDisconnect = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('not connected to DevTools');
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

/**
 * ChromeDriver's DevTools socket dies when Android kills the renderer. The
 * session never reconnects, so start another one and put the test's page
 * state back before the navigation is retried. `noReset` leaves Chrome's
 * localStorage, and the keep flag stops the mock build from clearing the card.
 */
export const recoverChrome = async () => {
  if ((process.env.APPIUM_PLATFORM ?? 'android').toLowerCase() !== 'ios') {
    execFileSync('adb', ['-s', androidSerial(), 'reverse', 'tcp:3000', 'tcp:3000'], { stdio: 'inherit' });
  }
  await browser.reloadSession();
  keepScriptId = undefined;
  const { installRpcInitScript, republishRpcConfig, resetRpcInitScript } = await import('./pageRpc');
  const { installTestAccountScript, republishTestAccount, resetTestAccountScript } =
    await import('./testAccount');
  resetRpcInitScript();
  resetTestAccountScript();
  await installRpcInitScript();
  await installTestAccountScript();
  keepScriptId = await addInitScript(
    `try { sessionStorage.setItem(${JSON.stringify(KEEP_PENDING_BRIDGES_KEY)}, '1'); } catch {}`
  );
  // Before the first document. Republish runs after that load, which is too late
  // for a gate read the page makes while it boots.
  const boot = rpcConfigBootSource();
  if (boot) setRpcConfigBootId(await addInitScript(boot));
  const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
  try {
    await browser.url(base);
  } catch (error) {
    if (!isDevtoolsDisconnect(error)) throw error;
    throw new Error('Chrome lost DevTools again after a new session', { cause: error });
  }
  await republishTestAccount();
  await republishRpcConfig();
};

/** `browser.url`, and a new Chrome session when the last one lost DevTools. */
export const visit = async (url: string) => {
  try {
    await browser.url(url);
  } catch (error) {
    if (!isDevtoolsDisconnect(error)) throw error;
    console.warn('Chrome lost DevTools. Starting a new session and retrying the navigation.');
    await recoverChrome();
    await browser.url(url);
  }
};
