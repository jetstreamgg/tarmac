import { armComplianceMock } from '../complianceGate';
import { setPersonalSign } from '../pageRpc';
import { SavingsPage } from '../pages/SavingsPage';

// The signature step is a prelude on the savings supply Confirm. Country and
// signedForCurrentVersion come from the compliance mock; the wallet's eth_sign
// is held, rejected, or answered by the RPC shim. A dropped DevTools connection
// reloads logged out of the dialog, and the supply is opened and confirmed again.
// The held mode is republished with the session, so the step can still be seen.

describe('Terms signature gate', () => {
  afterEach(async () => {
    try {
      await setPersonalSign(null);
    } catch {
      // The session is already gone. The next case resets the shim on connect.
    }
  });

  it('US user without a signature gets the signature step, then the transaction runs', async () => {
    await armComplianceMock({
      allowed: true,
      hold: false,
      termsAccepted: false,
      countryCode: 'US',
      signed: false
    });
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Base', { expectTerms: true });
    await setPersonalSign('hold');
    await savings.openSupplyModal();
    await savings.fillAmount('2');
    await savings.reviewAndConfirm({ waitForSuccess: false });
    await savings.expectSignatureStep();
    await setPersonalSign('sign');
    await savings.expectSuccess();
  });

  it('Rejecting the signature fails the step in place and retry recovers', async () => {
    await armComplianceMock({
      allowed: true,
      hold: false,
      termsAccepted: false,
      countryCode: 'US',
      signed: false
    });
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Base', { expectTerms: true });
    await setPersonalSign('reject');
    await savings.openSupplyModal();
    await savings.fillAmount('2');
    await savings.reviewAndConfirm({ waitForSuccess: false });
    await savings.expectSignatureRejected();
    await setPersonalSign('sign');
    await savings.retrySignature();
    await savings.expectSuccess();
  });

  it('US user already signed for the current version sees no added step', async () => {
    await armComplianceMock({
      allowed: true,
      hold: false,
      termsAccepted: false,
      countryCode: 'US',
      signed: true
    });
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Base', { expectTerms: true });
    await savings.openSupplyModal();
    await savings.fillAmount('2');
    await savings.reviewAndConfirm({ waitForSuccess: false });
    await savings.expectNoSignatureStep();
  });

  it('Non-US non-VPN user without a signature sees no added step', async () => {
    await armComplianceMock({
      allowed: true,
      hold: false,
      termsAccepted: false,
      countryCode: 'XX',
      signed: false
    });
    const savings = new SavingsPage();
    await savings.gotoConnected('Tenderly Base', { expectTerms: true });
    await savings.openSupplyModal();
    await savings.fillAmount('2');
    await savings.reviewAndConfirm({ waitForSuccess: false });
    await savings.expectNoSignatureStep();
  });
});
