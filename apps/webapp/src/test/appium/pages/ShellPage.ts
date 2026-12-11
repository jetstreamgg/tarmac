import { browser, $ } from '@wdio/globals';
import { chromeWasJustRestored, isDevtoolsDisconnect, visit } from '../visit';

const CONSENT_VALUE = encodeURIComponent(JSON.stringify({ posthog: false, google_analytics: false }));

const DESTINATIONS = ['/portfolio', '/earn', '/stake', '/convert'] as const;

const clickVisibleButton = async (label: string) => {
  const clicked = await browser.execute((name: string) => {
    const matches = [...document.querySelectorAll('button')].filter(el => {
      if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
      return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === name;
    });
    const button = matches.find(el => el.getClientRects().length > 0) ?? matches[0];
    if (!(button instanceof HTMLElement)) return false;
    button.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`No visible button "${label}"`);
};

/** Chrome on a phone, for the bottom navbar. Selectors stay here. */
export class ShellPage {
  async openConnected() {
    let detail = 'the navbar did not appear';
    let landed = false;
    try {
      await browser.waitUntil(
        async () => {
          try {
            // A first connect can leave /portfolio for /earn. The bar is on both.
            if (!landed) {
              landed = true;
              await this.land('/portfolio');
              return false;
            }
            if (!(await this.ensureConnected())) {
              detail = await browser.getUrl().catch(() => detail);
              return false;
            }
            detail = 'navbar missing';
            return await this.navbarVisible();
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (!isDevtoolsDisconnect(error)) throw error;
            landed = false;
            return false;
          }
        },
        { timeout: 90_000, interval: 500 }
      );
    } catch {
      throw new Error(`Connected shell did not appear (${detail})`);
    }
  }

  /** The bottom bar is on screen, its active pill is showing, and the desktop pills are not. */
  async expectMobileNav() {
    let detail = 'navbar missing';
    try {
      await browser.waitUntil(
        async () => {
          try {
            if (!(await this.ensureConnected())) return false;
            const state = await this.navState();
            detail = `navbar=${state.navbar} pill=${state.pill} desktopHidden=${state.desktopHidden}`;
            return state.navbar && state.pill && state.desktopHidden;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (!isDevtoolsDisconnect(error)) throw error;
            await this.land('/portfolio');
            return false;
          }
        },
        { timeout: 30_000, interval: 300 }
      );
    } catch {
      throw new Error(`Mobile navbar was not showing (${detail})`);
    }
  }

  /** Each bottom-nav tap lands on that destination and keeps the active pill. */
  async expectDestinations() {
    for (const path of DESTINATIONS) {
      await this.expectDestination(path);
    }
  }

  /**
   * The bar is as wide as the phone's layout viewport. Playwright locks the
   * window to 393px; the emulator keeps its own width, and the bar must not pass it.
   */
  async expectNavbarFitsViewport() {
    let detail = 'navbar missing';
    try {
      await browser.waitUntil(
        async () => {
          try {
            if (!(await this.ensureConnected())) return false;
            const box = await this.navbarBox();
            if (!box) {
              detail = 'navbar missing';
              return false;
            }
            detail = `${box.width}px in a ${box.inner}px viewport`;
            return box.width > 0 && box.width <= box.inner + 1;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (!isDevtoolsDisconnect(error)) throw error;
            await this.land('/portfolio');
            return false;
          }
        },
        { timeout: 30_000, interval: 300 }
      );
    } catch {
      throw new Error(`Navbar did not fit the viewport (${detail})`);
    }
  }

  private async expectDestination(path: string) {
    let detail = path;
    try {
      await browser.waitUntil(
        async () => {
          try {
            if (!(await this.ensureConnected())) return false;
            const url = await browser.getUrl();
            detail = url;
            if (this.matches(url, path) && (await this.pillVisible())) return true;
            if (!(await this.clickNav(path))) {
              detail = `no mobile-nav-${path.slice(1)} on ${url}`;
            }
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : detail;
            if (!isDevtoolsDisconnect(error)) throw error;
            await this.land('/portfolio');
            return false;
          }
        },
        { timeout: 30_000, interval: 400 }
      );
    } catch {
      throw new Error(`Bottom nav did not open ${path} (${detail})`);
    }
  }

  /** One navigation. The cookie is written first so the next document does not raise the banner. */
  private async land(path: string) {
    await this.seedCookie();
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(new URL(path, base).href);
    await this.seedNotice();
  }

  /**
   * Wallet connected and the banner gone. A restored session reloads logged out,
   * so the next poll opens /portfolio and connects again. Connecting itself may
   * leave /portfolio for /earn, and that redirect is left alone.
   */
  private async ensureConnected() {
    if (chromeWasJustRestored()) {
      await this.land('/portfolio');
      return false;
    }
    if (await this.bannerOpen()) {
      await this.land(await this.currentPath());
      return false;
    }
    await this.seedNotice();
    if (!(await this.connected())) {
      await this.clickConnectOnce();
      return false;
    }
    return true;
  }

  private async currentPath() {
    const url = await browser.getUrl().catch(() => '');
    try {
      const parsed = new URL(url);
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      return '/portfolio';
    }
  }

  private async seedCookie() {
    await browser.execute((value: string) => {
      document.cookie = `sky_consent=${value}; path=/; max-age=31536000; SameSite=Lax`;
    }, CONSENT_VALUE);
  }

  private async seedNotice() {
    await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
  }

  private async clickConnectOnce() {
    if (await this.connected()) return;
    try {
      await clickVisibleButton('Connect Batch Mock Wallet');
      const terms = $('[data-testid="terms-modal"]');
      if ((await terms.isExisting()) && (await terms.isDisplayed())) {
        await terms.$('[role="checkbox"]').click();
        await clickVisibleButton('Agree and continue');
      }
    } catch (error) {
      if (!isDevtoolsDisconnect(error)) return;
      await this.land('/portfolio');
    }
  }

  private async clickNav(path: string) {
    const clicked = await browser.execute(
      (id: string) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!(el instanceof HTMLElement) || el.getClientRects().length === 0) return false;
        el.click();
        return true;
      },
      `mobile-nav-${path.slice(1)}`
    );
    return clicked;
  }

  private async connected() {
    return /0x/.test(await this.chipText());
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }

  private async bannerOpen() {
    return browser.execute(() => {
      const banner = document.querySelector('[aria-label="Cookie consent"]');
      return banner instanceof HTMLElement && banner.getClientRects().length > 0;
    });
  }

  private async navbarVisible() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="mobile-navbar"]');
      return el instanceof HTMLElement && el.getClientRects().length > 0;
    });
  }

  private async pillVisible() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="mobile-nav-active-pill"]');
      return el instanceof HTMLElement && el.getClientRects().length > 0;
    });
  }

  private async navState() {
    return browser.execute(() => {
      const shown = (id: string) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        return el instanceof HTMLElement && el.getClientRects().length > 0;
      };
      return {
        navbar: shown('mobile-navbar'),
        pill: shown('mobile-nav-active-pill'),
        desktopHidden: !shown('nav-stake')
      };
    });
  }

  private async navbarBox() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="mobile-navbar"]');
      if (!(el instanceof HTMLElement) || el.getClientRects().length === 0) return null;
      return { width: el.getBoundingClientRect().width, inner: window.innerWidth };
    });
  }

  private matches(url: string, path: string) {
    try {
      const pathname = new URL(url).pathname.replace(/\/$/, '') || '/';
      return pathname === path;
    } catch {
      return false;
    }
  }
}
