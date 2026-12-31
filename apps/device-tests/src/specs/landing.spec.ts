import { SavingsPage } from '../pages/SavingsPage';
import { WalletGatePage } from '../pages/WalletGatePage';
import { armComplianceMock } from '../complianceGate';

// The skip-auth build never opens the terms modal. Arming the compliance mock
// before the next load is the device equivalent of forceAuthChecks plus the
// /ip/status, /address/status and /terms-acceptance/check routes.

describe('accept terms', () => {
  it('accept terms', async () => {
    await armComplianceMock({ allowed: true, hold: false, termsAccepted: false });
    const gate = new WalletGatePage();
    await gate.open();
    await gate.connectExpectingTerms();
  });
});

describe('Deep links', () => {
  it('a connected deep link still puts the wallet on the named chain', async () => {
    const savings = new SavingsPage();
    await savings.openFromNetworkLink();
    await savings.connect();
    await savings.expectNetworkLabel('Tenderly Base');
    await savings.expectNetworkParamSpent();
  });
});
