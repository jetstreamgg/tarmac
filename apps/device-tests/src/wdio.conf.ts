import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browser } from '@wdio/globals';
// The WebdriverIO namespace lives in @wdio/types, which is not a direct dependency.
// webdriverio already depends on it, so this import is what CI can resolve.
import type {} from 'webdriverio';
import { installDevtoolsRecovery, visit } from './visit';

const baseUrl = process.env.APPIUM_BASE_URL ?? 'http://127.0.0.1:3000';
const platform = (process.env.APPIUM_PLATFORM ?? 'android').toLowerCase();

const androidSerial = () => {
  const chosen = process.env.ANDROID_UDID?.trim();
  if (chosen) return chosen;
  let out: string;
  try {
    out = execFileSync('adb', ['devices'], { encoding: 'utf8' });
  } catch {
    throw new Error('adb is not on PATH. Install Android platform-tools, then re-run.');
  }
  const serials = out
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.endsWith('\tdevice'))
    .map(line => line.split(/\s+/)[0]);
  if (serials.length === 1) return serials[0];
  if (serials.length === 0) {
    throw new Error(
      'No Android device is online. Boot an emulator or connect a device with USB debugging, then re-run.'
    );
  }
  throw new Error(
    `More than one Android device is online (${serials.join(', ')}). Set ANDROID_UDID to the one to drive.`
  );
};

const bootedIosSimulator = () => {
  const chosen = process.env.IOS_UDID?.trim();
  if (chosen) return chosen;
  let out: string;
  try {
    out = execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted'], { encoding: 'utf8' });
  } catch {
    throw new Error('xcrun simctl is not available. Install Xcode, then re-run.');
  }
  const udids = [...out.matchAll(/\(([0-9A-F-]{36})\) \(Booted\)/g)].map(match => match[1]);
  if (udids.length === 1) return udids[0];
  if (udids.length === 0) {
    throw new Error('No iOS simulator is booted. Boot one in Simulator, then re-run.');
  }
  throw new Error(
    `More than one iOS simulator is booted (${udids.join(', ')}). Set IOS_UDID to the one to drive.`
  );
};

// A local device's Chrome version varies, so the driver fetches a matching
// chromedriver. CI sets CHROMEDRIVER_EXECUTABLE to a checksummed Chrome 113
// binary and must not ask the server to download one.
const androidChrome = () => {
  const udid = androidSerial();
  const chromedriver = process.env.CHROMEDRIVER_EXECUTABLE?.trim();
  return {
    platformName: 'Android' as const,
    'appium:automationName': 'UiAutomator2',
    'appium:udid': udid,
    browserName: 'Chrome' as const,
    ...(chromedriver
      ? { 'appium:chromedriverExecutable': chromedriver }
      : { 'appium:chromedriverAutodownload': true }),
    'wdio:enforceWebDriverClassic': true,
    'appium:autoGrantPermissions': true,
    'appium:noReset': true,
    // A Play Store emulator image answers `settings` late. The session still starts.
    ...(process.env.CI ? { 'appium:ignoreHiddenApiPolicyError': true, 'appium:adbExecTimeout': 60_000 } : {}),
    'appium:chromeOptions': {
      w3c: true,
      args: [
        '--disable-fre',
        '--no-first-run',
        '--disable-notifications',
        // The API 34 image's Chrome 113 isolates sites into extra renderers. The
        // emulator kills one while the dev app loads, and the DevTools socket dies.
        ...(process.env.CI
          ? [
              '--disable-site-isolation-trials',
              '--disable-features=IsolateOrigins,site-per-process',
              '--renderer-process-limit=1'
            ]
          : [])
      ]
    }
  };
};

// The simulator shares the host network, so Safari loads 127.0.0.1:3000 directly.
const iosSafari = () => ({
  platformName: 'iOS' as const,
  'appium:automationName': 'XCUITest',
  'appium:udid': bootedIosSimulator(),
  browserName: 'Safari' as const,
  'appium:noReset': true,
  'appium:autoAcceptAlerts': true,
  'appium:safariInitialUrl': baseUrl,
  'appium:webviewConnectTimeout': 60_000,
  'appium:wdaLaunchTimeout': 180_000,
  'appium:wdaConnectionTimeout': 180_000,
  'wdio:enforceWebDriverClassic': true
});

const capabilities = platform === 'ios' ? iosSafari() : androidChrome();

export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: [fileURLToPath(new URL('./specs/**/*.spec.ts', import.meta.url))],
  maxInstances: 1,
  execArgv: ['--import', new URL('./register-alias.mjs', import.meta.url).href],
  capabilities: [capabilities],
  logLevel: 'info',
  bail: 0,
  baseUrl,
  waitforTimeout: 10_000,
  connectionRetryTimeout: platform === 'ios' ? 300_000 : 120_000,
  connectionRetryCount: 1,
  hostname: '127.0.0.1',
  port: 4723,
  path: '/',
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    // One case burns on the L2 and claims on Ethereum. Each of those waits is up to 90s.
    // A native deposit confirms, relays, and waits on the card. A withdrawal also proves.
    timeout: 600_000
  },
  onPrepare: async () => {
    if (platform !== 'ios' && new URL(baseUrl).hostname === '127.0.0.1') {
      execFileSync('adb', ['-s', androidSerial(), 'reverse', 'tcp:3000', 'tcp:3000'], { stdio: 'inherit' });
    }
    // Playwright's global setup: 900 USDS on Ethereum, 10000 USDS on each L2, for every pool address.
    // WDIO still starts workers after an onPrepare throw, so a failed fund would
    // otherwise show up as a zero balance in the spec.
    try {
      execFileSync(
        'pnpm',
        [
          'exec',
          'tsx',
          '--import',
          fileURLToPath(new URL('./register-alias.mjs', import.meta.url)),
          fileURLToPath(new URL('./prepareAccounts.ts', import.meta.url))
        ],
        // Two levels below the repo root, so the fork file path in the e2e helpers still resolves.
        { stdio: 'inherit', cwd: fileURLToPath(new URL('..', import.meta.url)) }
      );
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  },
  before: async () => {
    await installDevtoolsRecovery();
    if (platform === 'ios') {
      await browser.waitUntil(
        async () => {
          const contexts = await browser.getContexts();
          const names = contexts.map(context => (typeof context === 'string' ? context : context.id));
          const webview = names.find(name => name.includes('WEBVIEW'));
          if (!webview) return false;
          if ((await browser.getContext()) !== webview) {
            try {
              await browser.switchContext(webview);
            } catch {
              return false;
            }
          }
          return true;
        },
        { timeout: 60_000, interval: 1_000, timeoutMsg: 'Safari web view did not attach' }
      );
    }
    const { installRpcInitScript } = await import('./pageRpc');
    const { installTestAccountScript } = await import('./testAccount');
    try {
      await installRpcInitScript();
      await installTestAccountScript();
    } catch (error) {
      // Safari has no Chrome DevTools init-script hook. The mock wallet reads the account from sessionStorage.
      if (platform !== 'ios') throw error;
      console.warn(`iOS session has no init script: ${error instanceof Error ? error.message : error}`);
    }
    // Land on the app origin before any spec writes sessionStorage. A blank tab denies it.
    await visit(baseUrl);
  },
  beforeTest: async test => {
    const { claimTestAccount } = await import('./testAccount');
    await claimTestAccount(test.title, baseUrl);
  }
};
