import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browser } from '@wdio/globals';
import type {} from '@wdio/types';

const baseUrl = process.env.APPIUM_BASE_URL ?? 'http://127.0.0.1:3000';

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

const udid = androidSerial();

// UiAutomator2 downloads a chromedriver that matches the device's Chrome.
const androidChrome = {
  platformName: 'Android' as const,
  'appium:automationName': 'UiAutomator2',
  'appium:udid': udid,
  browserName: 'Chrome' as const,
  'appium:chromedriverAutodownload': true,
  'wdio:enforceWebDriverClassic': true,
  'appium:autoGrantPermissions': true,
  'appium:noReset': true,
  'appium:chromeOptions': {
    w3c: true,
    args: ['--disable-fre', '--no-first-run', '--disable-notifications']
  }
};

export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: [fileURLToPath(new URL('./specs/**/*.spec.ts', import.meta.url))],
  maxInstances: 1,
  execArgv: ['--import', new URL('./register-alias.mjs', import.meta.url).href],
  capabilities: [androidChrome],
  logLevel: 'info',
  bail: 0,
  baseUrl,
  waitforTimeout: 10_000,
  connectionRetryTimeout: 120_000,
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
    if (new URL(baseUrl).hostname === '127.0.0.1') {
      execFileSync('adb', ['-s', udid, 'reverse', 'tcp:3000', 'tcp:3000'], { stdio: 'inherit' });
    }
    // Playwright's global setup: 900 USDS on Ethereum, 10000 USDS on each L2, for every pool address.
    execFileSync(
      'pnpm',
      [
        'exec',
        'tsx',
        '--import',
        './src/test/appium/register-alias.mjs',
        './src/test/appium/prepareAccounts.ts'
      ],
      { stdio: 'inherit' }
    );
  },
  before: async () => {
    const { installRpcInitScript } = await import('./pageRpc');
    const { installTestAccountScript } = await import('./testAccount');
    await installRpcInitScript();
    await installTestAccountScript();
    // Land on the app origin before any spec writes sessionStorage. A blank tab denies it.
    await browser.url(baseUrl);
  },
  beforeTest: async test => {
    const { useClaimedTestAccount } = await import('./testAccount');
    await useClaimedTestAccount(test.title, baseUrl);
  }
};
