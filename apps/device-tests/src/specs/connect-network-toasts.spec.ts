import { browser } from '@wdio/globals';
import { RestrictedRegionPage } from '../pages/RestrictedRegionPage';

// Restricted connect toasts, the one-line network toast, and the stack when a
// network change lands while the connect toast is still coming up.

const AUTO_SWITCH = "We've switched your network automatically";

describe('Connect and network toasts', () => {
  it('Network toast is the one-line Network changed to {network} copy', async () => {
    const region = new RestrictedRegionPage('full');
    await region.gotoConnected('/earn/savings');
    await region.switchChain('Tenderly Base');
    await region.expectToast('Network changed to');
    const body = await region.bodyText();
    if (body.includes('The network has changed') || body.includes('Switched to')) {
      throw new Error('Old network toast copy was still showing');
    }
  });

  it('Connect toast shows first, then the network toast joins above it', async () => {
    const region = new RestrictedRegionPage('us');
    await region.open('/earn/savings');
    // Watch during connect: each toast is only up for a few seconds.
    await region.tapConnect();

    let connectAt = 0;
    let networkAt = 0;
    let switched = false;
    try {
      await browser.waitUntil(
        async () => {
          const connected = await browser.execute(() =>
            /0x/.test(document.querySelector('[data-testid="wallet-chip"]')?.textContent ?? '')
          );
          if (connected && !switched) {
            switched = true;
            await region.switchChain('Tenderly Base');
          }
          const body = await region.bodyText();
          if (
            !connectAt &&
            (body.includes('Wallet connected. Earn is withdraw only') ||
              body.includes('Wallet connected. Earn is view only'))
          ) {
            connectAt = Date.now();
          }
          if (!networkAt && (body.includes('Network changed to') || body.includes(AUTO_SWITCH))) {
            networkAt = Date.now();
          }
          return connectAt > 0 && networkAt > 0;
        },
        { timeout: 90_000, interval: 200, timeoutMsg: 'Stacked toasts did not appear' }
      );
    } catch (error) {
      const body = await region.bodyText();
      throw new Error(`Stacked toasts did not appear (body="${body.slice(0, 220)}")`, { cause: error });
    }
    if (networkAt < connectAt) throw new Error('The network toast appeared before the connect toast');
    await browser.pause(4500);
    await region.expectNoToast('Wallet connected. Earn is withdraw only');
    await region.expectNoToast('Wallet connected. Earn is view only');
  });
});
