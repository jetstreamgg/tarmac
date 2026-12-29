import { browser } from '@wdio/globals';
import { dismissNotification, tapTestId } from './tap';
import { isDevtoolsDisconnect } from './visit';

const isIos = () =>
  String((browser.capabilities as { platformName?: string }).platformName ?? '').toLowerCase() === 'ios';

/**
 * The visible control with this test id. A phone and a desktop menu can both be in the document.
 * Safari drops an element click() on the Radix trigger, so iOS uses the driver click.
 */
const clickVisible = async (testId: string) => {
  if (!isIos()) {
    await tapTestId(testId);
    return;
  }
  const elements = await browser.$$(`[data-testid="${testId}"]`);
  for (const element of elements) {
    try {
      if (!(await element.isDisplayed())) continue;
      await element.click();
      return;
    } catch (error) {
      if (isDevtoolsDisconnect(error)) throw error;
    }
  }
  throw new Error(`No visible [data-testid="${testId}"]`);
};

const switchState = () =>
  browser.execute(() => {
    const matches = [...document.querySelectorAll('[data-testid="batch-transactions-switch"]')].filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0
    );
    const toggle = matches[0];
    if (!toggle) return 'hidden' as const;
    if (toggle.getAttribute('data-disabled') !== null || toggle.getAttribute('aria-disabled') === 'true') {
      return 'disabled' as const;
    }
    const on =
      toggle.getAttribute('aria-checked') === 'true' || toggle.getAttribute('data-state') === 'checked';
    return on ? ('on' as const) : ('off' as const);
  });

const menuOpen = () =>
  browser.execute(
    () => document.querySelector('[data-testid="nav-more"]')?.getAttribute('data-state') === 'open'
  );

/** The phone menu is a sheet. Its close animation keeps the switch laid out for 300ms. */
const waitForMenuClosed = async () => {
  await browser
    .waitUntil(async () => !(await menuOpen()) && (await switchState()) === 'hidden', {
      timeout: 5_000,
      interval: 100
    })
    .catch(() => undefined);
};

/**
 * Closes the More menu if it is open. The sheet covers Connect, so a leftover
 * menu from a previous case keeps the mock wallet from connecting.
 */
export async function closeMoreMenu() {
  await dismissNotification();
  if (!(await menuOpen()) && (await switchState()) === 'hidden') return;
  try {
    await clickVisible('nav-more-close');
  } catch (error) {
    if (isDevtoolsDisconnect(error)) throw error;
    await browser.execute(() => {
      const close = document.querySelector('[data-testid="nav-more-close"]');
      if (close instanceof HTMLElement) close.click();
    });
  }
  await waitForMenuClosed();
}

/**
 * Turns bundled transactions off from the nav menu. A reload clears the saved
 * setting, so a recovered Chrome session calls this again before the next confirm.
 */
export async function disableBundling() {
  let detail = 'the menu did not open';
  // A closed menu hides the switch too. Remember that it was turned off, or the
  // next poll treats that hidden switch as "menu never opened" and opens it again.
  let turnedOff = false;
  await dismissNotification();
  await browser
    .waitUntil(
      async () => {
        try {
          const state = await switchState();
          if (state === 'off') turnedOff = true;
          if (turnedOff && state === 'hidden' && !(await menuOpen())) return true;
          if (state === 'hidden' || state === 'disabled') {
            if (state === 'hidden') await clickVisible('nav-more');
            detail =
              state === 'hidden' ? 'the bundling switch did not appear' : 'the bundling switch was disabled';
            return false;
          }
          if (state === 'on') {
            await clickVisible('batch-transactions-switch');
            detail = 'the bundling switch stayed on';
            return false;
          }
          // Closing starts a 300ms sheet animation. Checking the switch in the
          // same turn still sees it, and the next poll can reopen the menu.
          await closeMoreMenu();
          if (turnedOff && (await switchState()) === 'hidden' && !(await menuOpen())) return true;
          detail = 'the menu stayed open';
          return false;
        } catch (error) {
          detail = error instanceof Error ? error.message : detail;
          if (
            !isDevtoolsDisconnect(error) &&
            !(error instanceof Error && error.message.startsWith('No visible'))
          ) {
            throw error;
          }
          return false;
        }
      },
      { timeout: 45_000, interval: 500 }
    )
    .catch(async () => {
      const hint = await browser
        .execute(() => {
          const menu = document.querySelector('[data-testid="nav-more"]');
          const toggle = document.querySelector('[data-testid="batch-transactions-switch"]');
          return `viewport ${window.innerWidth}px, menu ${menu?.getAttribute('data-state') ?? 'missing'}, switch ${toggle ? 'in document' : 'absent'}`;
        })
        .catch(() => 'page not readable');
      throw new Error(`Bundling stayed on (${detail}; ${hint})`);
    });
}
