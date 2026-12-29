import { AppShellPage } from '../pages/AppShellPage';

// A worker can load the app. The same checks as the Playwright suite, on the device.
// The device suite runs one case at a time, so the second case records its own load.

describe('Debug parallel setup', () => {
  it('Check page loads correctly', async () => {
    const page = new AppShellPage();
    console.log(`Debug test using account: ${await page.account()}`);
    await page.open();
    await page.expectLoaded();
  });

  it('Check parallel execution with delays', async () => {
    const page = new AppShellPage();
    const worker = (await page.account()).slice(-4);
    console.log(`Worker ${worker} starting at ${new Date().toISOString()}`);
    await page.open();
    await page.expectLoaded();
    console.log(`Worker ${worker} finished at ${new Date().toISOString()}`);
  });
});
