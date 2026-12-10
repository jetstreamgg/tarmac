import { randomBytes } from 'node:crypto';
import { AppLoaderPage } from '../pages/AppLoaderPage';

// First-visit loader and the cached portfolio decision. The same cases as the Playwright suite.
// The mock build wipes localStorage on boot, so a returning wallet is seeded after the
// connect button is on screen. An empty wallet is published before the navigation.

const throwawayAddress = () => `0x${randomBytes(20).toString('hex')}`;

describe('app loader and portfolio decision cache', () => {
  it('the root path lands on Earn for an unknown visitor', async () => {
    const page = new AppLoaderPage();
    await page.open('/');
    await page.expectPath('/earn');
  });

  it('first connect plays the loader once and caches the settled decision', async () => {
    const page = new AppLoaderPage();
    await page.useEmptyWallet(throwawayAddress());
    await page.open('/portfolio');
    await page.waitForConnectButton();
    await page.allowMotion();
    await page.expectNoLoader();

    await page.clickConnect();
    await page.expectLoaderVisible();
    await page.expectLoaderGone();
    await page.expectPath('/earn');
    await page.expectRevealClass();
    await page.expectPlayed();
    await page.expectCachedDecision({ outcome: 'simulate', tab: 'idle' });
    await page.expectLastOutcome('simulate');
    await page.expectNoLoader();
  });

  it('a returning wallet (cached decision) skips the loader on connect', async () => {
    const page = new AppLoaderPage();
    await page.open('/portfolio');
    await page.waitForConnectButton();
    const seededAt = await page.seedReturningWallet();

    await page.connect();
    await page.expectNoLoader();
    await page.expectNoRevealClass();
    await page.expectPath('/portfolio');
    await page.expectDecisionRewritten(seededAt);
  });

  it('a new wallet still gets the held cover in a browser that already played', async () => {
    const page = new AppLoaderPage();
    await page.useEmptyWallet(throwawayAddress());
    await page.open('/portfolio');
    await page.waitForConnectButton();
    await page.markPlayed();
    await page.allowMotion();

    await page.clickConnect();
    await page.expectLoaderVisible();
    await page.expectLoaderGone();
    await page.expectPath('/earn');
  });
});
