import { browser } from '@wdio/globals';
import {
  COMPLIANCE_MOCK_KEY,
  COMPLIANCE_TERMS_VERSION,
  type ComplianceMockConfig
} from '@/test/e2e/utils/complianceMock';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { addInitScript, removeInitScript } from './pendingStore';

type BootState = { config?: ComplianceMockConfig; scriptId?: string };

/**
 * One record for the worker. The spec and the recovery import this module
 * through different paths, and a second copy would not see a plain `let`.
 */
const bootState = (): BootState => {
  const bag = globalThis as { __tarmacComplianceBoot?: BootState };
  bag.__tarmacComplianceBoot ??= {};
  return bag.__tarmacComplianceBoot;
};

/** Publishes the mock for the next load. The page that is up now still skips the checks. */
export async function armComplianceMock(config: ComplianceMockConfig) {
  // Remember it before the write. The write itself can be the command that loses DevTools.
  bootState().config = config;
  await browser.execute(
    (key: string, value: string) => {
      sessionStorage.setItem(key, value);
    },
    COMPLIANCE_MOCK_KEY,
    JSON.stringify(config)
  );
}

/** The next test arms its own mock. A recovered session must not keep this one. */
export function clearArmedComplianceMock() {
  bootState().config = undefined;
}

/** The script id belonged to the Chrome session that just died. */
export function resetComplianceBootScript() {
  bootState().scriptId = undefined;
}

/**
 * Writes the armed mock before the next document. The page reads it at startup,
 * which is already over by the time a later script can touch sessionStorage.
 */
export async function installComplianceBootScript() {
  const config = bootState().config;
  if (!config) return;
  bootState().scriptId = await addInitScript(
    `try { sessionStorage.setItem(${JSON.stringify(COMPLIANCE_MOCK_KEY)}, ${JSON.stringify(JSON.stringify(config))}); } catch {}`
  );
}

/** Drops the recovery script so the next test's load does not put the mock back. */
export async function dropComplianceBootScript() {
  const identifier = bootState().scriptId;
  bootState().scriptId = undefined;
  if (!identifier) return;
  try {
    await removeInitScript(identifier);
  } catch {
    // The session that installed it is already gone.
  }
}

export async function complianceLog() {
  return browser.execute(() => ({
    order: window.__complianceOrder ?? [],
    screening: window.__screeningCount ?? 0
  }));
}

/** Lets a held `/address/status` answer. No-op when this load is not holding one. */
export async function releaseScreening() {
  await browser.execute(() => {
    window.__screeningReleased = true;
  });
}

export async function claimedAccount() {
  const account = await browser.execute(
    (key: string) => sessionStorage.getItem(key),
    APPIUM_TEST_ACCOUNT_KEY
  );
  if (!account) throw new Error('No claimed test account');
  return account;
}

/** The browser half of an accepted terms gate. Call it after the load that clears storage, before connect. */
export async function seedLocalTerms(address: string) {
  await browser.execute(
    (addr: string, version: string) => {
      localStorage.setItem(`sky.termsAccepted:${addr.toLowerCase()}:${version}`, 'true');
    },
    address,
    COMPLIANCE_TERMS_VERSION
  );
}
