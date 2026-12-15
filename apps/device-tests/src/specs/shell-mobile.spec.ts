import { ShellPage } from '../pages/ShellPage';

// Bottom navbar on a phone. The same cases as the Playwright suite. The cookie
// is seeded before each load so the banner does not cover the bar. A dropped
// DevTools connection reloads logged out, and the flow opens /portfolio and
// connects again before the next check or tap.

describe('Shell — mobile navbar (G3)', () => {
  it('renders the bottom navbar at 393px with desktop pills hidden', async () => {
    const shell = new ShellPage();
    await shell.openConnected();
    await shell.expectMobileNav();
  });

  it('navigates all four destinations', async () => {
    const shell = new ShellPage();
    await shell.openConnected();
    await shell.expectDestinations();
  });

  it('viewport matches comp width', async () => {
    const shell = new ShellPage();
    await shell.openConnected();
    await shell.expectNavbarFitsViewport();
  });
});
