import { browser } from '@wdio/globals';
import { APPIUM_TEST_ACCOUNT_KEY } from '../../e2e/utils/testWallets';
import { visit } from '../visit';

/** The loaded home page. Selectors stay here. */
export class AppShellPage {
  async open() {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(new URL('/', base).href);
  }

  async account() {
    const account = await browser.execute(
      (key: string) => sessionStorage.getItem(key) ?? '',
      APPIUM_TEST_ACCOUNT_KEY
    );
    if (!account) throw new Error('No claimed test account');
    return account;
  }

  /** The root is on screen and the document has styles. React has mounted into `#root`. */
  async expectLoaded() {
    let detail = '';
    let loaded: {
      button: boolean;
      width: number;
      height: number;
      title: string;
      url: string;
    } | null = null;
    await browser
      .waitUntil(
        async () => {
          const next = await browser.execute(() => {
            const root = document.querySelector('#root');
            const visible = root instanceof HTMLElement && root.getClientRects().length > 0;
            const mounted = root instanceof HTMLElement && root.childElementCount > 0;
            const button = [...document.querySelectorAll('button')].some(el =>
              (el.textContent ?? '').includes('Connect Mock Wallet')
            );
            return {
              ready: visible && mounted && document.styleSheets.length > 0,
              visible,
              mounted,
              styles: document.styleSheets.length,
              button,
              width: window.innerWidth,
              height: window.innerHeight,
              title: document.title,
              url: location.pathname
            };
          });
          detail = `visible=${next.visible} mounted=${next.mounted} styles=${next.styles}`;
          if (!next.ready) return false;
          loaded = next;
          return true;
        },
        { timeout: 30_000, interval: 250 }
      )
      .catch(() => {
        throw new Error(`The app did not load (${detail})`);
      });
    if (!loaded) throw new Error(`The app did not load (${detail})`);
    console.log(`Viewport size: ${loaded.width}x${loaded.height}`);
    console.log(`Mock wallet button visible: ${loaded.button}`);
    console.log(`Page URL: ${loaded.url}`);
    console.log(`Page title: ${loaded.title}`);
  }
}
