import { PortfolioPage } from '../pages/PortfolioPage';
import { clearArmedPageClock } from '../pendingStore';

// Portfolio on /portfolio. The same read cases as the Playwright suite, on
// the device. Claim stays unclicked: the Pendle convert quote is not on the
// fork. A dropped DevTools connection reinstalls the maturity clock and
// opens the page again.

describe('Portfolio — disconnected', () => {
  it('smoke: shell renders connect prompt and statistics', async () => {
    const portfolio = new PortfolioPage();
    await portfolio.openDisconnected();
    await portfolio.expectDisconnectedShell();
  });
});

describe('Portfolio — connected', () => {
  it('smoke: shell renders earnings card', async () => {
    const portfolio = new PortfolioPage();
    await portfolio.openConnected();
    await portfolio.expectConnectedShell();
  });

  it('smoke: Supplied/Idle tab toggle', async () => {
    const portfolio = new PortfolioPage();
    await portfolio.openConnected();
    await portfolio.expectConnectedShell();
    await portfolio.switchToIdleTab();
    await portfolio.switchToSuppliedTab();
  });
});

describe('Portfolio — matured Pendle', () => {
  afterEach(async () => {
    await clearArmedPageClock();
  });

  it('matured PT-sUSDS renders in Supplied carousel with Claim CTA', async () => {
    const portfolio = new PortfolioPage();
    await portfolio.stageMaturedPtSusds();
    await portfolio.openMatured();
    await portfolio.expectConnectedShell();
    await portfolio.expectMaturedPendle();
  });
});
