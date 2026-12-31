import { armComplianceMock } from '../complianceGate';
import { WalletGatePage } from '../pages/WalletGatePage';

// The aborted /check is the subject. The compliance mock rejects the POST, which
// is the device equivalent of Playwright aborting the route. An empty terms
// endpoint opens the same card without a request, so the test also requires the
// rejected call. A dropped DevTools connection logs the wallet out, and the
// flow connects again.

describe('Terms check — network failure', () => {
  it('shows error modal with Retry and Disconnect when terms /check fails', async () => {
    await armComplianceMock({ allowed: true, hold: false, termsAccepted: false, abortTermsCheck: true });
    const gate = new WalletGatePage();
    await gate.open();
    await gate.expectTermsCheckFailure();
  });
});
