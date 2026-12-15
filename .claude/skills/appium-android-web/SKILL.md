---
name: appium-android-web
description: >-
  Drive the tarmac webapp in Chrome with Appium on an Android emulator or any
  USB or wireless Android device. Use when writing or running Appium tests,
  Android emulator tests, on-device browser tests, or mobile coverage of a
  webapp flow such as Bridge CCTP.
---

# Appium on Android (webapp in Chrome)

The product under test is the webapp in **device Chrome**, not a native APK. Page content is a web DOM. Use CSS selectors. Native UiSelector locators cannot see `data-testid`.

Follow [bridge-cctp-l2-ethereum](../bridge-cctp-l2-ethereum/SKILL.md) for the L2 → Ethereum CCTP flow. This skill is only the device, the server, and the session.

## Layout

```
apps/device-tests/src/
  wdio.conf.ts
  pages/<Flow>Page.ts
  specs/<flow>.spec.ts
```

Playwright's `testDir` is `apps/webapp/src/test/e2e/tests`. The device suite lives in `apps/device-tests`, so Playwright does not collect it. Specs call a page object. Do not put selectors in the spec.

Stack: WebdriverIO + Appium 2 + the UiAutomator2 driver. Add those devDependencies only when creating this suite.

## Device

1. `adb devices -l`. Use a row whose state is `device`.
2. One device: use its serial as `appium:udid`. An emulator serial looks like `emulator-5554`. A phone serial is longer. The spec does not branch on which it is.
3. Several devices: ask which serial. Do not pick one.
4. None, and the user asked for an emulator: `emulator -list-avds`, ask which AVD if several, boot it, wait until `adb devices` shows `device`.
5. None, and the user asked for a phone: stop. They need USB debugging, or `adb connect <ip>:<port>` for a device they already paired. Do not walk through pairing.

Chrome must be installed. Read its major version:

```bash
adb -s <serial> shell dumpsys package com.android.chrome | grep versionName
```

## Dev server

From the repo root, if it is not already up:

```bash
VITE_CCTP_FORK_IRIS_URL=/__fork-iris pnpm -F webapp dev
```

`VITE_CCTP_FORK_IRIS_URL` is what sends the mock wallet's CCTP burns to the dev server's `/__fork-iris`. Leave it out of `.env`. Playwright's CCTP specs stub Circle and need that request.

Vite listens on port **3000** with `--host`. Chrome on the device loads the URL, so `127.0.0.1` is the **device** loopback. Forward it before the session:

```bash
adb -s <serial> reverse tcp:3000 tcp:3000
```

Open `http://127.0.0.1:3000`. If reverse fails on an emulator only, use `http://10.0.2.2:3000` (the emulator's alias for the host). A physical device has no `10.0.2.2`; use reverse, or the host LAN IP.

Read `apps/webapp/.env` before testing. Do not print secret values. The mock-wallet build needs:

- `VITE_USE_MOCK_WALLET=true` — confirms stay in the page. A real wallet (MetaMask, WalletConnect) is out of scope.
- `VITE_SKIP_AUTH_CHECK=true` — skips the terms modal.
- `VITE_RPC_PROVIDER_TENDERLY` and `VITE_TENDERLY_RPC_NAME` — the Tenderly multichain fork. CCTP attestation on that fork is the dev server's `/__fork-iris`, which exists only while `vite` is serving.

If mock wallet is off, say so and stop. Do not flip `.env` unless the user asks.

## Session

Start Appium 2 (`appium`, default port 4723) with the UiAutomator2 driver installed (`appium driver install uiautomator2`). Capabilities:

```ts
{
  platformName: 'Android',
  'appium:automationName': 'UiAutomator2',
  'appium:udid': '<serial>',
  browserName: 'Chrome',
  'appium:chromedriverAutodownload': true,
  'appium:autoGrantPermissions': true,
  'appium:noReset': true,
  'appium:chromeOptions': {
    w3c: true,
    args: ['--disable-fre', '--no-first-run', '--disable-notifications']
  }
}
```

Do not set `appium:app`. This is a browser session. `browserName: Chrome` is already the web context; do not switch to `WEBVIEW`.

If Chrome shows a first-run screen (Accept, No thanks, Use without an account), dismiss it and navigate again.

`wdio.conf.ts`: `baseUrl` is the device-reachable origin above, `hostname: '127.0.0.1'`, `port: 4723`, mocha, spec timeout 180s. One spec, `maxInstances: 1`.

## Locators

Priority: `[data-testid="..."]`, then a button whose visible text is exact.

- The mock connect control is mounted twice. Desktop is `display: none` below the `lg` breakpoint; the phone copy is `position: fixed` at the bottom right. Click the one `isDisplayed()` returns true for. Labels: `Connect Mock Wallet` and `Connect Batch Mock Wallet`. CCTP uses **Connect Mock Wallet**. The batch connector sends legs separately and can drop the deposit.
- After connect, `[data-testid="wallet-chip"]` text matches `/0x/`. Retry the click until it does (a click before wagmi is ready no-ops). Timeout 90s.
- If `[data-testid="terms-modal"]` appears, tick the checkbox and press `Agree and continue`.
- The connected account is fixed when the mock wagmi config is created (`getTestWalletAddress(0)` unless the page already had `__TEST_ACCOUNT__`). Writing `__TEST_ACCOUNT__` after load does not change it. Fund the address the chip shows.
- Chain switch has no app control. From the test:

```ts
await browser.execute(async () => {
  const trigger = window.__MOCK_SWITCH_CHAIN__;
  if (!trigger) throw new Error('Mock wallet switch hook is missing. Is VITE_USE_MOCK_WALLET on?');
  await trigger('Tenderly Base');
});
await browser.waitUntil(
  async () => (await browser.execute(() => window.__MOCK_APP_CHAIN__?.().name)) === 'Tenderly Base',
  { timeout: 15_000 }
);
```

Names: `Tenderly Mainnet`, `Tenderly Base`, `Tenderly Arbitrum`, `Tenderly Optimism`, `Tenderly Unichain`. Match is case-insensitive; wait for the config's casing.

- Fill a web input with `setValue`. Then blur (`document.activeElement` blur via `execute`) so the Android keyboard does not cover the next button.
- A toast can cover a control. Close it with the button named `Close notification` and retry the click.

## Run

```bash
cd apps/device-tests
pnpm exec wdio run src/wdio.conf.ts --spec src/specs/<spec>.spec.ts
```

One spec. Do not start the whole folder on the first run. If chromedriver fails to start, its major version does not match device Chrome; leave `chromedriverAutodownload` on and re-read `versionName`.
