import { EarnMarketplacePage } from '../pages/EarnMarketplacePage';

// Earn marketplace smoke. The same cases as the Playwright suite, on the device.
// A restrictive geo lookup would hide Savings, so the drill-down keeps it enabled.

describe('Earn marketplace — shell', () => {
  it('smoke: default view renders featured cards and opportunities table', async () => {
    const earn = new EarnMarketplacePage();
    await earn.open();
    await earn.expectDefaultShell();
  });

  it('smoke: token URL filter shows clear-filters control', async () => {
    const earn = new EarnMarketplacePage();
    await earn.open('token=usdc');
    await earn.expectTokenFilterActive();
  });
});

describe('Earn marketplace — drill-down', () => {
  it('smoke: savings row opens product detail', async () => {
    const earn = new EarnMarketplacePage();
    await earn.open('geo_module_savings=true');
    await earn.connectAndReturn('geo_module_savings=true');
    await earn.openSavingsDetail();
  });
});
