import { PendlePage } from '../pages/PendlePage';
import { clearArmedPageClock } from '../pendingStore';

// PT-sUSDS on /earn/fixed/:slug. The same read cases as the Playwright suite,
// on the device. The on-chain buy stays out: the Pendle quote API is not on
// the fork. A dropped DevTools connection reinstalls the pre-maturity clock
// and opens the page again.

describe('Pendle', () => {
  afterEach(async () => {
    await clearArmedPageClock();
  });

  it('PT-sUSDS detail page renders chart and transactions', async () => {
    const pendle = new PendlePage();
    await pendle.gotoConnected();
    await pendle.expectReadOnlyShell();
    await pendle.expectSupplyOrPosition();
  });

  it('opens a market detail page via its slug deeplink', async () => {
    const pendle = new PendlePage();
    await pendle.gotoConnected();
    await pendle.expectSupplyCard();
  });

  it('redirects the legacy market/:address path to the slug route', async () => {
    const pendle = new PendlePage();
    await pendle.openLegacyMarket();
  });

  it('falls back to the Earn marketplace for an unknown slug', async () => {
    const pendle = new PendlePage();
    await pendle.openUnknownSlug();
  });

  it('supply modal opens for PT-sUSDS', async () => {
    const pendle = new PendlePage();
    await pendle.gotoConnected();
    await pendle.openSupplyModal();
  });
});
