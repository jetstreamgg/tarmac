import { browser } from '@wdio/globals';
import { isDevtoolsDisconnect } from './visit';

const intercepted = (error: unknown) =>
  error instanceof Error && error.message.includes('element click intercepted');

const isIos = () =>
  String((browser.capabilities as { platformName?: string }).platformName ?? '').toLowerCase() === 'ios';

/** The first-connect cover hides the page and lets touches fall through to the shell. */
const loaderCoverUp = () =>
  browser.execute(
    () =>
      document.documentElement.hasAttribute('data-app-loader-cover') ||
      document.querySelector('[data-testid="app-loader"]') instanceof HTMLElement
  );

const waitForLoaderCover = async () => {
  await browser.waitUntil(async () => !(await loaderCoverUp()), {
    timeout: 20_000,
    interval: 200,
    timeoutMsg: 'App loader cover stayed up'
  });
};

/**
 * Android's click is a real touch. Safari's click command scrolls the control
 * under the browser chrome, skips the click, and still reports success, so iOS
 * activates the element itself. `element.click()` fires only `click`. Radix
 * tabs change on `mousedown`, so a Convert/Bridge pill stays put unless the
 * press is sent first.
 */
const pressInPage = (el: HTMLElement) => {
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
  el.click();
};

const activate = async (element: WebdriverIO.Element) => {
  if (isIos()) {
    await browser.execute(pressInPage, element);
    return;
  }
  try {
    await element.click();
  } catch (error) {
    if (isDevtoolsDisconnect(error) || !intercepted(error)) throw error;
    // A toast can sit on the control. A finger hits the toast, so clear it and tap again.
    // The connect cover is the other one: it turns page touches off, and the
    // network toast it was holding appears the moment the cover ends.
    await dismissNotification();
    if (await loaderCoverUp()) await waitForLoaderCover();
    await dismissNotification();
    await element.click();
  }
};

/** Safari reports isDisplayed false for a control that has a box, including through its fade. */
const onScreen = async (element: WebdriverIO.Element) => {
  try {
    if (await element.isDisplayed()) return true;
  } catch (error) {
    if (isDevtoolsDisconnect(error)) throw error;
  }
  try {
    return await browser.execute(
      (el: HTMLElement) => el instanceof HTMLElement && el.getClientRects().length > 0,
      element
    );
  } catch (error) {
    if (isDevtoolsDisconnect(error)) throw error;
    return false;
  }
};

const scrollAndClick = async (element: WebdriverIO.Element) => {
  try {
    await element.scrollIntoView({ block: 'center', inline: 'center' });
  } catch (error) {
    if (isDevtoolsDisconnect(error)) throw error;
  }
  await activate(element);
};

const isStale = (error: unknown) =>
  error instanceof Error && error.message.includes('stale element reference');

/** The marker is gone: the page replaced the node between the mark and the tap. */
const tapTargetLost = (error: unknown) =>
  error instanceof Error &&
  (isStale(error) ||
    error.message.includes("element wasn't found") ||
    error.message.includes('still not existing'));

const clearTapTarget = () =>
  browser
    .execute(() => {
      document.querySelector('[data-tap-target]')?.removeAttribute('data-tap-target');
    })
    .catch(() => undefined);

/**
 * Marks a control, then taps that marker. A stake position card can replace the
 * node after the mark, and Chrome then reports the marker as missing. Mark again
 * and tap the control that is on screen now.
 */
async function tapMarked(mark: () => Promise<boolean>, missing: string) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(await mark())) {
      lastError = new Error(missing);
      await browser.pause(200);
      continue;
    }
    try {
      const target = await browser.$('[data-tap-target="1"]');
      await target.waitForExist({ timeout: 2_000 });
      await activate(target);
      return;
    } catch (error) {
      if (isDevtoolsDisconnect(error) || !tapTargetLost(error)) throw error;
      lastError = error;
    } finally {
      await clearTapTarget();
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error(missing);
}

/**
 * A real tap on the first on-screen match. The control is scrolled to the middle
 * first, clear of the browser chrome. Android sends a touch there. Safari's
 * click command does not run the handler, so iOS activates the element.
 *
 * The connect cover replaces the control while a tap is waiting it out, so a
 * stale reference is looked up once more.
 */
export async function tap(selector: string) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const elements = await browser.$$(selector);
    for (const element of elements) {
      try {
        if (!(await onScreen(element))) continue;
        await scrollAndClick(element);
        return;
      } catch (error) {
        if (isDevtoolsDisconnect(error)) throw error;
        lastError = error;
        if (isStale(error)) break;
      }
    }
    if (!isStale(lastError)) break;
    if (await loaderCoverUp()) await waitForLoaderCover();
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error(`No visible element for ${selector}`);
}

export const tapTestId = (testId: string) => tap(`[data-testid="${testId}"]`);

const shownTestIdScript = (ids: string[], click: boolean) => {
  const shown = (id: string) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!(el instanceof HTMLElement)) return false;
    let node: HTMLElement | null = el;
    while (node) {
      if (getComputedStyle(node).display === 'none') return false;
      node = node.parentElement;
    }
    return true;
  };
  document.querySelector('[data-tap-target]')?.removeAttribute('data-tap-target');
  const id = ids.find(shown);
  const el = id ? document.querySelector(`[data-testid="${id}"]`) : null;
  if (!(el instanceof HTMLElement)) return false;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (click) {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    el.click();
  } else el.setAttribute('data-tap-target', '1');
  return true;
};

/**
 * Taps the first test id that is not `display: none`. A phone layout and a
 * desktop row share the action, and Safari's visibility check misses the one
 * that is actually shown inside a dialog.
 */
export async function tapShownTestId(testIds: string[]) {
  // iOS clicks in this same script. A second command receives a node the position
  // card has already replaced, and the click reports it as detached.
  if (isIos()) {
    const clicked = await browser.execute(shownTestIdScript, testIds, true);
    if (!clicked) throw new Error(`No visible element for ${testIds.join(' or ')}`);
    return;
  }
  await tapMarked(
    () => browser.execute(shownTestIdScript, testIds, false),
    `No visible element for ${testIds.join(' or ')}`
  );
}

/** The chip test id is the wrapper. The control that opens the drawer is the button inside it. */
export const tapButtonInside = (testId: string) => tap(`[data-testid="${testId}"] button`);

const buttonLabel = async (button: WebdriverIO.Element) => {
  const aria = ((await button.getAttribute('aria-label')) ?? '').replace(/\s+/g, ' ').trim();
  if (aria) return aria;
  // Safari's getText() is empty for a control it considers hidden, including a dialog button that is on screen.
  const text = await button.getProperty('textContent');
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
};

/**
 * A button whose label is exactly `label`. `startsWith` also accepts "Supply …".
 * The match is the button's own text: Safari reports no visible text for a dialog
 * button, so WebDriver's getText() never finds Confirm.
 */
export async function tapButtonLabel(label: string, options?: { enabled?: boolean; startsWith?: boolean }) {
  await tapMarked(
    () =>
      browser.execute(
        (name: string, requireEnabled: boolean, startsWith: boolean) => {
          document.querySelector('[data-tap-target]')?.removeAttribute('data-tap-target');
          const buttons = [...document.querySelectorAll('button')].filter(el => {
            if (!(el instanceof HTMLButtonElement)) return false;
            if (requireEnabled && el.disabled) return false;
            const aria = (el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
            const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
            const labelText = aria || text;
            return labelText === name || (startsWith && labelText.startsWith(`${name} `));
          });
          const button = buttons.find(el => el.getClientRects().length > 0) ?? buttons[0];
          if (!(button instanceof HTMLButtonElement)) return false;
          button.scrollIntoView({ block: 'center', inline: 'center' });
          button.setAttribute('data-tap-target', '1');
          return true;
        },
        label,
        options?.enabled ?? false,
        options?.startsWith ?? false
      ),
    `No visible button "${label}"`
  );
}

/** The last button of this name. A header control and a footer can share a label. */
export async function tapLastButton(label: string) {
  const buttons = await browser.$$('button');
  const names: string[] = [];
  let match: WebdriverIO.Element | undefined;
  for (const button of buttons) {
    try {
      const text = await buttonLabel(button);
      if (text) names.push(text);
      if (text === label) match = button;
    } catch (error) {
      if (isDevtoolsDisconnect(error)) throw error;
    }
  }
  if (!match) throw new Error(`No button "${label}". Buttons were "${names.join(' | ') || '(none)'}"`);
  await scrollAndClick(match);
}

/** Closes toasts that are on screen. A toast can cover the control a tap is aimed at. */
export async function dismissNotification() {
  // The close control sits on the toast's corner. A touch there is easy to miss,
  // and the toast keeps covering the page for its exit, so activate it directly
  // and wait until it has left. Sonner's close button is "Close toast"; the
  // older toast used "Close notification". The toaster sits above the lookup
  // sheet, so a leftover toast takes the tap meant for a control under it.
  const clicked = await browser.execute(() => {
    const buttons = [
      ...document.querySelectorAll(
        'button[aria-label="Close toast"], button[aria-label="Close notification"], button[aria-label="Close all notifications"]'
      )
    ].filter((el): el is HTMLElement => el instanceof HTMLElement);
    for (const button of buttons) button.click();
    return buttons.length;
  });
  if (!clicked) return;
  await browser
    .waitUntil(
      async () =>
        browser.execute(() =>
          [...document.querySelectorAll('[data-sonner-toast]')].every(
            el => el.getAttribute('data-removed') === 'true' || el.getAttribute('data-mounted') !== 'true'
          )
        ),
      { timeout: 3_000, interval: 100 }
    )
    .catch(() => undefined);
}

/** Taps the leaf inside a test id whose text contains `fragment`. A label's tap toggles its checkbox. */
export const tapTextInside = (testId: string, fragment: string) =>
  tapText(`[data-testid="${testId}"]`, fragment);

/** Taps the leaf inside `rootSelector` whose text contains `fragment`. */
export async function tapText(rootSelector: string, fragment: string) {
  await tapMarked(
    () =>
      browser.execute(
        (selector: string, text: string) => {
          document.querySelector('[data-tap-target]')?.removeAttribute('data-tap-target');
          const root = document.querySelector(selector);
          if (!(root instanceof HTMLElement)) return false;
          const nodes = [root, ...root.querySelectorAll('*')];
          const target =
            nodes.find(
              el =>
                el instanceof HTMLElement &&
                el.childElementCount === 0 &&
                (el.textContent ?? '').includes(text)
            ) ?? root;
          if (!(target instanceof HTMLElement)) return false;
          target.setAttribute('data-tap-target', '1');
          target.scrollIntoView({ block: 'center', inline: 'center' });
          return true;
        },
        rootSelector,
        fragment
      ),
    `No "${fragment}" inside ${rootSelector}`
  );
}
