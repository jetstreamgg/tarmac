import { browser } from '@wdio/globals';
import { accountPool } from '@/test/e2e/utils/accountPoolManager';
import {
  KEEP_LIMITED_ACCESS_KEY,
  KEEP_PENDING_BRIDGES_KEY,
  MOCK_SAFE_STORAGE_KEY,
  PAGE_CLOCK_OFFSET_KEY
} from '@/test/e2e/utils/mockStorage';
import { MORPHO_LIQUIDITY_KEY, STAKE_INDEXER_KEY } from '@/test/e2e/utils/browserRpcShim';
import { COMPLIANCE_MOCK_KEY } from '@/test/e2e/utils/complianceMock';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { addInitScript, clearArmedPageClock } from './pendingStore';
import { clearArmedComplianceMock, dropComplianceBootScript } from './complianceGate';
import { dropKeepOnLoad, visit } from './visit';

const STORAGE_KEY = APPIUM_TEST_ACCOUNT_KEY;

let installed = false;
let claimedAccount: string | undefined;

/** A reloaded Chrome session has none of the scripts installed on the previous one. */
export function resetTestAccountScript() {
  installed = false;
}

/** The claimed address lives in this process. A new Chrome session needs it copied back. */
export async function republishTestAccount() {
  if (!claimedAccount) return;
  await browser.execute(
    (key: string, value: string) => {
      sessionStorage.setItem(key, value);
    },
    STORAGE_KEY,
    claimedAccount
  );
}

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
  await dropKeepOnLoad();
  // The previous test's mock and page clock must not ride along on this session.
  await clearArmedPageClock();
  clearArmedComplianceMock();
  await dropComplianceBootScript();
  const holderId =
    title
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'appium';
  const accountIndex = await accountPool.claimAccount(holderId);
  const account = accountPool.getAccountAddress(accountIndex);
  claimedAccount = account;
  console.log(`Appium test "${title}" claimed account ${accountIndex}: ${account}`);

  const publish = () =>
    browser.execute(
      (
        key: string,
        value: string,
        keepKey: string,
        limitedKey: string,
        clockKey: string,
        safeKey: string,
        indexerKey: string,
        liquidityKey: string,
        complianceKey: string
      ) => {
        sessionStorage.setItem(key, value);
        // One browser session covers the file. Drop the previous test's reload hooks
        // and any stake indexer or vault-liquidity answer left by an earlier spec.
        sessionStorage.removeItem(keepKey);
        sessionStorage.removeItem(limitedKey);
        sessionStorage.removeItem(clockKey);
        sessionStorage.removeItem(safeKey);
        sessionStorage.removeItem(indexerKey);
        sessionStorage.removeItem(liquidityKey);
        sessionStorage.removeItem(complianceKey);
      },
      STORAGE_KEY,
      account,
      KEEP_PENDING_BRIDGES_KEY,
      KEEP_LIMITED_ACCESS_KEY,
      PAGE_CLOCK_OFFSET_KEY,
      MOCK_SAFE_STORAGE_KEY,
      STAKE_INDEXER_KEY,
      MORPHO_LIQUIDITY_KEY,
      COMPLIANCE_MOCK_KEY
    );

  try {
    await publish();
  } catch {
    await visit(baseUrl);
    await publish();
  }
  await visit(baseUrl);
}
