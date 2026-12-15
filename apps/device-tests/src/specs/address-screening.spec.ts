import { SavingsPage } from '../pages/SavingsPage';
import { WalletGatePage } from '../pages/WalletGatePage';
import { resetRpcShim } from '../pageRpc';
import { poll } from '../pendingStore';
import {
  armComplianceMock,
  claimedAccount,
  complianceLog,
  releaseScreening,
  seedLocalTerms
} from '../complianceGate';

// When address screening runs. The same cases as the Playwright suite, on the device.
// A non-US origin, so Confirm does not also ask for a terms signature.

describe('Address screening', () => {
  afterEach(async () => {
    try {
      await releaseScreening();
    } catch {
      // The session is already gone, so there is nothing left to release.
    }
  });

  it('a new wallet is screened after the terms check and before the terms modal', async () => {
    await armComplianceMock({ allowed: true, hold: false, termsAccepted: false });
    const gate = new WalletGatePage();
    await gate.open();
    await gate.connectAndAccept();
    await poll(
      async () => {
        const log = await complianceLog();
        return log.order.join() === 'check,screening' && log.screening === 1;
      },
      30_000,
      'Screening did not follow the terms check once'
    );
  });

  it('a screened-out new wallet gets the blocked screen, never the terms', async () => {
    await armComplianceMock({ allowed: false, hold: false, termsAccepted: false });
    const gate = new WalletGatePage();
    await gate.open();
    await gate.clickConnect();
    await gate.expectBlockedWithoutTerms();
  });

  it("a returning wallet is screened on the transaction's first screen, not on connect", async () => {
    await armComplianceMock({ allowed: true, hold: true, termsAccepted: true });
    const savings = new SavingsPage();
    await savings.open();
    await seedLocalTerms(await claimedAccount());
    await resetRpcShim();
    await savings.connect();
    await savings.switchChain('Tenderly Base');
    await savings.openSupplyModal();
    if ((await complianceLog()).screening !== 0) throw new Error('Connect screened the returning wallet');

    await savings.fillAmount('2');
    await poll(
      async () => (await complianceLog()).screening === 1,
      60_000,
      'A valid amount did not screen once'
    );
    await savings.clickReview();
    await savings.expectConfirmHeld();
    await releaseScreening();
    await savings.clickConfirm();
    await savings.expectSuccess();
    if ((await complianceLog()).screening !== 1) throw new Error('Confirm screened a second time');
  });
});
