import { browser } from '@wdio/globals';
import { accountPool } from '../e2e/utils/accountPoolManager';
import {
  KEEP_PENDING_BRIDGES_KEY,
  MOCK_SAFE_STORAGE_KEY,
  PAGE_CLOCK_OFFSET_KEY
} from '../e2e/utils/mockStorage';
import { APPIUM_TEST_ACCOUNT_KEY } from '../e2e/utils/testWallets';
import { addInitScript } from './pendingStore';

const STORAGE_KEY = APPIUM_TEST_ACCOUNT_KEY;

let installed = false;

/** Copies the claimed address onto `window.__TEST_ACCOUNT__` before the app creates the mock wallet. */
export async function installTestAccountScript() {
  if (installed) return;
  installed = true;
  await addInitScript(`try {
    const account = sessionStorage.getItem(${JSON.stringify(STORAGE_KEY)});
    if (account) window.__TEST_ACCOUNT__ = account;
  } catch {}`);
}

/**
 * Claims the next pre-funded pool address and reloads so the mock wallet connects as that address.
 * `prepareAccounts.ts` has already funded it. The percent-button case is the only spec that rewrites a balance.
 */
export async function claimTestAccount(title: string, baseUrl: string) {
  const holderId =
    title
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'appium';
  const accountIndex = await accountPool.claimAccount(holderId);
  const account = accountPool.getAccountAddress(accountIndex);
  console.log(`Appium test "${title}" claimed account ${accountIndex}: ${account}`);

  const publish = () =>
    browser.execute(
      (key: string, value: string, keepKey: string, clockKey: string, safeKey: string) => {
        sessionStorage.setItem(key, value);
        // One browser session covers the file. Drop the previous test's reload hooks.
        sessionStorage.removeItem(keepKey);
        sessionStorage.removeItem(clockKey);
        sessionStorage.removeItem(safeKey);
      },
      STORAGE_KEY,
      account,
      KEEP_PENDING_BRIDGES_KEY,
      PAGE_CLOCK_OFFSET_KEY,
      MOCK_SAFE_STORAGE_KEY
    );

  try {
    await publish();
  } catch {
    await browser.url(baseUrl);
    await publish();
  }
  await browser.url(baseUrl);
}
