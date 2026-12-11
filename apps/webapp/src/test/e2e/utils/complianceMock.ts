/**
 * Device stand-in for the Playwright route mocks in mock-terms-gate.ts.
 *
 * The skip-auth build never screens. A device spec writes COMPLIANCE_MOCK_KEY
 * before the next navigation. This runs at module init, which is early enough
 * for Safari (no init script) and for device Chrome (its init script does not
 * run in the page world). The wrapper answers /ip/status, /terms-acceptance/check
 * and /address/status so those calls never reach the provider. Enhanced
 * screening is refused: a $2 supply must use the standard tier, and a hit here
 * would bill the stricter one.
 */

export const COMPLIANCE_MOCK_KEY = '__complianceMock';

/** The version `mockTermsCheck` reports. The local acceptance flag is keyed by it. */
export const COMPLIANCE_TERMS_VERSION = '1.0';

export type ComplianceMockConfig = {
  allowed: boolean;
  /** Hold every standard screening until the test sets `window.__screeningReleased`. */
  hold: boolean;
  termsAccepted: boolean;
  /**
   * Reject `POST /terms-acceptance/check` like a dropped connection. The check
   * retries, then the error card offers Retry and Disconnect.
   */
  abortTermsCheck?: boolean;
  /** `/ip/status` country. Unset stays non-US, so Confirm does not ask for a signature. */
  countryCode?: string;
  /** `signedForCurrentVersion` on `/terms-acceptance/check`. */
  signed?: boolean;
};

declare global {
  interface Window {
    __complianceMockInstalled?: boolean;
    __complianceOrder?: string[];
    __screeningCount?: number;
    __screeningReleased?: boolean;
    /** How many `/terms-acceptance/check` calls this load rejected. */
    __termsCheckAborts?: number;
  }
}

const pathname = (url: string) => {
  try {
    return new URL(url, window.location.origin).pathname;
  } catch {
    return '';
  }
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

/** Reads the key and, when present, re-enables the compliance checks and answers them. */
export function installComplianceMock() {
  if (typeof window === 'undefined' || window.__complianceMockInstalled) return;
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(COMPLIANCE_MOCK_KEY);
  } catch {
    return;
  }
  if (!raw) return;

  let config: ComplianceMockConfig;
  try {
    config = JSON.parse(raw) as ComplianceMockConfig;
  } catch {
    return;
  }

  window.__FORCE_AUTH_CHECKS__ = true;
  window.__complianceMockInstalled = true;
  window.__complianceOrder = [];
  window.__screeningCount = 0;
  window.__screeningReleased = !config.hold;
  window.__termsCheckAborts = 0;

  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const path = pathname(url);

    if (path.endsWith('/ip/status')) {
      return json({
        country_code: config.countryCode ?? 'XX',
        is_vpn: false,
        is_restricted_region: false
      });
    }
    if (path.endsWith('/address/status/enhanced')) {
      return json({ error: 'enhanced address screening is not mocked' }, 500);
    }
    if (path.endsWith('/address/status')) {
      window.__screeningCount = (window.__screeningCount ?? 0) + 1;
      window.__complianceOrder?.push('screening');
      while (!window.__screeningReleased) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return json({ addressAllowed: config.allowed });
    }
    if (path.endsWith('/terms-acceptance/check') && method === 'POST') {
      window.__complianceOrder?.push('check');
      if (config.abortTermsCheck) {
        window.__termsCheckAborts = (window.__termsCheckAborts ?? 0) + 1;
        throw new TypeError('Failed to fetch');
      }
      return json({
        accepted: config.termsAccepted,
        signedForCurrentVersion: config.signed === true,
        latestVersion: COMPLIANCE_TERMS_VERSION,
        effectiveDate: '2026-08-01',
        messageToSign:
          'By signing this message I confirm that I have read and agree to the sky.money Terms of Use and Privacy Policy.'
      });
    }
    return original(input, init);
  };
}
