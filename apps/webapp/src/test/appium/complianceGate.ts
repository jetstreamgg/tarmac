import { browser } from '@wdio/globals';
import {
  COMPLIANCE_MOCK_KEY,
  COMPLIANCE_TERMS_VERSION,
  type ComplianceMockConfig
} from '../e2e/utils/complianceMock';
import { APPIUM_TEST_ACCOUNT_KEY } from '../e2e/utils/testWallets';

/** Publishes the mock for the next load. The page that is up now still skips the checks. */
export async function armComplianceMock(config: ComplianceMockConfig) {
  await browser.execute(
    (key: string, value: string) => {
      sessionStorage.setItem(key, value);
    },
    COMPLIANCE_MOCK_KEY,
    JSON.stringify(config)
  );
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
