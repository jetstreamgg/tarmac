import { browser, $ } from '@wdio/globals';
import { PT_SUSDS_EXPIRY_SEC } from '../../e2e/utils/pendleE2e';
import { PAGE_CLOCK_OFFSET_KEY } from '../../e2e/utils/mockStorage';
import { removeInitScript, shiftPageClock } from '../pendingStore';
import { chromeWasJustRestored, isDevtoolsDisconnect, visit } from '../visit';

const GEO = 'geo_module_savings=true&geo_module_rewards=true&geo_module_fixed=true&geo_module_expert=true';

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

/** Phone navigation for the network-switching cases. Selectors stay here. */
export class NetworkSwitchPage {
  /**
   * The last navigation. A dropped DevTools connection reloads whatever URL
   * was open and loses the in-flight switch, so the wait runs this again.
   */
  private replay: (() => Promise<void>) | null = null;
  private replayed = false;
  private clockScriptId: string | undefined;
  /** Screen text seen while a switch was settling, before the assertion wait. */
  private witnessed: string[] = [];

  /** Connect on Portfolio, move to Tenderly Base, and let the manual-switch toast leave. */
  async connectOnBase() {
    await this.visitPath(`/portfolio?${GEO}`);
    await this.connect();
    await this.switchWallet('Tenderly Base');
    await this.waitForText('The network has changed', false);
    // That toast has left. Don't let it fail a later "no toast" assertion.
    this.witnessed = [];
  }

  /** Connect where the test already is. The default chain is Tenderly Mainnet. */
  async connectOnPortfolio() {
    await this.connect();
  }

  /**
   * Runs `step` after Base is connected, and runs the whole thing again when
   * Chrome drops DevTools during a later assertion.
   */
  async fromBase(step: () => Promise<void>) {
    const run = async () => {
      await this.connectOnBase();
      await step();
    };
    this.replay = run;
    await run();
  }

  async open(path: string) {
    const run = async () => {
      await this.visitPath(path);
    };
    this.replay = run;
    await run();
  }

  /** Adds a step to the recovery replay, and runs only the new step now. */
  async and(step: () => Promise<void>) {
    const previous = this.replay;
    const run = async () => {
      if (previous) await previous();
      await step();
    };
    this.replay = run;
    this.replayed = false;
    await step();
  }

  private async visitPath(path: string) {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(new URL(path, base).href);
  }

  /** Freeze the UI clock 30 days before the Pendle expiry, so the fixed row stays live. */
  async freezeFixedMarketClock() {
    const targetMs = (PT_SUSDS_EXPIRY_SEC - 30 * 86_400) * 1000;
    const offset = targetMs - Date.now();
    this.clockScriptId = await shiftPageClock(offset);
  }

  async clearFixedMarketClock() {
    const scriptId = this.clockScriptId;
    this.clockScriptId = undefined;
    if (scriptId) {
      try {
        await removeInitScript(scriptId);
      } catch {
        // The session that installed it is already gone.
      }
    }
    try {
      await browser.execute((key: string) => sessionStorage.removeItem(key), PAGE_CLOCK_OFFSET_KEY);
    } catch {
      // The page may already be gone.
    }
  }

  async clickNav(destination: 'stake' | 'earn' | 'portfolio') {
    const clicked = await browser.execute((name: string) => {
      const candidates = [
        ...document.querySelectorAll(`[data-testid="mobile-nav-${name}"], [data-testid="nav-${name}"]`)
      ];
      const visible = candidates.find(el => el instanceof HTMLElement && el.getClientRects().length > 0);
      const link = visible ?? candidates[0];
      if (!(link instanceof HTMLElement)) return false;
      link.click();
      return true;
    }, destination);
    if (!clicked && chromeWasJustRestored()) {
      await this.afterDrop();
      return;
    }
    if (!clicked) throw new Error(`No ${destination} navigation link`);
  }

  /** Below the md tier a row is an accordion. View details is the row click. */
  async openEarnCard(id: string) {
    // The marketplace paints after the nav click. A one-shot query runs before
    // the rows exist. Geo-blocked rows use a different test id, so the timeout
    // names whatever toggles are actually on the page.
    let detail = '';
    try {
      await browser.waitUntil(
        async () => {
          const snapshot = await browser.execute((rowId: string) => {
            const toggle = rowId.endsWith('-')
              ? document.querySelector(`[data-testid^="earn-card-toggle-${rowId}"]`)
              : document.querySelector(`[data-testid="earn-card-toggle-${rowId}"]`);
            if (toggle instanceof HTMLElement) return '';
            const ids = [...document.querySelectorAll('[data-testid*="card-toggle"]')]
              .map(el => el.getAttribute('data-testid') ?? '')
              .filter(Boolean)
              .slice(0, 6);
            return `${location.pathname}${location.search} [${ids.join(', ')}]`;
          }, id);
          if (snapshot) {
            detail = snapshot;
            return this.miss();
          }
          return true;
        },
        { timeout: 30_000, interval: 250 }
      );
    } catch (error) {
      if (isDevtoolsDisconnect(error)) {
        await this.afterDrop();
        await this.openEarnCard(id);
        return;
      }
      throw new Error(`No earn card ${id} (${detail || 'not rendered'})`);
    }
    const opened = await browser.execute((rowId: string) => {
      const toggle = rowId.endsWith('-')
        ? document.querySelector(`[data-testid^="earn-card-toggle-${rowId}"]`)
        : document.querySelector(`[data-testid="earn-card-toggle-${rowId}"]`);
      if (!(toggle instanceof HTMLElement)) return 'missing';
      if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
      return 'open';
    }, id);
    if (opened === 'missing') {
      if (chromeWasJustRestored()) {
        await this.afterDrop();
        await this.openEarnCard(id);
        return;
      }
      throw new Error(`No earn card ${id}`);
    }
    await browser.waitUntil(
      () =>
        browser.execute((rowId: string) => {
          const detail = rowId.endsWith('-')
            ? document.querySelector(`[data-testid^="earn-card-detail-${rowId}"]`)
            : document.querySelector(`[data-testid="earn-card-detail-${rowId}"]`);
          return detail instanceof HTMLElement;
        }, id),
      { timeout: 15_000, interval: 200, timeoutMsg: `Earn card ${id} did not expand` }
    );
    const clicked = await browser.execute((rowId: string) => {
      const detail = rowId.endsWith('-')
        ? document.querySelector(`[data-testid^="earn-card-detail-${rowId}"]`)
        : document.querySelector(`[data-testid="earn-card-detail-${rowId}"]`);
      const button = [...(detail?.querySelectorAll('button') ?? [])].find(
        el => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'View details'
      );
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    }, id);
    if (!clicked) throw new Error(`View details was not on the ${id} card`);
  }

  async armSwitchError(mode: 'reject' | 'error') {
    await browser.execute((next: 'reject' | 'error') => {
      window.__MOCK_SWITCH_CHAIN_ERROR__ = next;
    }, mode);
  }

  async parkUnanswered() {
    await browser.execute(() => {
      window.__MOCK_SWITCH_CHAIN_HANG__ = true;
      const park = window.__MOCK_PARK_WALLET_ON__;
      if (!park) throw new Error('Mock park hook is not installed (is this the mock build?)');
      park(137);
    });
  }

  async releaseSwitchHang() {
    await browser.execute(() => {
      window.__MOCK_SWITCH_CHAIN_HANG__ = false;
    });
  }

  async switchWallet(chainName: string) {
    await browser.execute(async (name: string) => {
      const trigger = window.__MOCK_SWITCH_CHAIN__;
      if (!trigger) throw new Error('Mock wallet switch hook is missing. Is VITE_USE_MOCK_WALLET on?');
      await trigger(name);
    }, chainName);
    await this.expectChain(chainName);
  }

  /** The closed trigger's typeahead selects the chain. A scripted click misses Radix's pointerup. */
  async selectNetwork(chainName: string) {
    const typed = await browser.execute((name: string) => {
      const trigger = document.querySelector('[data-testid="product-detail-network"]');
      if (!(trigger instanceof HTMLElement)) return false;
      trigger.focus();
      for (const letter of name) {
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: letter, bubbles: true, cancelable: true }));
      }
      return true;
    }, chainName);
    if (!typed) throw new Error('No network selector');
    await this.expectChain(chainName);
  }

  async clickSupply() {
    // The network control paints before the position read resolves, and that
    // read is what mounts the Supply button. Clicking on the first frame misses it.
    let detail = '';
    try {
      await browser.waitUntil(
        async () => {
          const snapshot = await browser.execute(() => {
            const matches = [...document.querySelectorAll('button')].filter(el => {
              const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
              return text === 'Supply' || text.startsWith('Supply ');
            });
            const button = matches.find(el => el.getClientRects().length > 0) ?? matches[0];
            if (button instanceof HTMLElement) {
              button.click();
              return '';
            }
            const marker = (id: string) =>
              document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement;
            return `${location.pathname}${location.search} skeleton=${marker('savings-position-card-skeleton')} error=${marker('savings-position-card-error')}`;
          });
          if (snapshot) {
            detail = snapshot;
            return this.miss();
          }
          return true;
        },
        { timeout: 30_000, interval: 250 }
      );
    } catch (error) {
      if (isDevtoolsDisconnect(error)) {
        await this.afterDrop();
        await this.clickSupply();
        return;
      }
      throw new Error(`No Supply button (${detail || 'not rendered'})`);
    }
  }

  async clickChainGuardSwitch() {
    const clicked = await browser.execute(() => {
      const button = document.querySelector('[data-testid="transaction-chain-guard-switch"]');
      if (!(button instanceof HTMLButtonElement) || button.disabled) return false;
      button.click();
      return true;
    });
    if (!clicked) throw new Error('Chain guard switch was not clickable');
  }

  async clickTestId(testId: string) {
    const clicked = await browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (!(el instanceof HTMLElement)) return false;
      el.click();
      return true;
    }, testId);
    if (!clicked) throw new Error(`No element [data-testid="${testId}"] to click`);
  }

  async expectChain(chainName: string) {
    let name = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => ({
            name: window.__MOCK_APP_CHAIN__?.().name ?? '',
            text: (document.body?.innerText ?? '').replace(/\s+/g, ' ')
          }));
          name = state.name;
          this.witnessed.push(state.text);
          return name === chainName;
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`App chain was "${name || 'unknown'}"`);
      });
  }

  async expectState(options: {
    url: RegExp;
    chain?: string;
    present?: string[];
    absent?: string[];
    testId?: string;
    testIdText?: string;
  }) {
    let detail = '';
    // A network toast lasts 5s, or 8s for the long mainnet explanation. On a
    // phone the URL and the chain often settle after that, so a phrase counts
    // once it has been on screen during this wait, not only on the last frame.
    // A phrase that must be absent fails the wait if it shows on any frame.
    const seen = new Set<string>();
    let forbidden = '';
    const earlier = this.witnessed;
    this.witnessed = [];
    const consider = (text: string) => {
      for (const phrase of options.present ?? []) {
        if (text.includes(phrase)) seen.add(phrase);
      }
      if (!forbidden) {
        for (const phrase of options.absent ?? []) {
          if (text.includes(phrase)) forbidden = phrase;
        }
      }
    };
    for (const text of earlier) consider(text);
    try {
      await browser.waitUntil(
        async () => {
          const state = await browser.execute(() => ({
            url: location.href,
            chain: window.__MOCK_APP_CHAIN__?.().name ?? '',
            text: (document.body?.innerText ?? '').replace(/\s+/g, ' ')
          }));
          consider(state.text);
          if (!options.url.test(state.url)) {
            detail = state.url;
            return this.miss();
          }
          if (options.chain && state.chain !== options.chain) {
            detail = `chain ${state.chain || 'unknown'}`;
            return this.miss();
          }
          const missing = (options.present ?? []).find(phrase => !seen.has(phrase));
          if (missing) {
            const at = state.text.toLowerCase().indexOf('network');
            const excerpt = at < 0 ? '' : state.text.slice(Math.max(0, at - 30), at + 70);
            detail = excerpt ? `missing "${missing}" near "${excerpt}"` : `missing "${missing}"`;
            return this.miss();
          }
          if (forbidden) {
            detail = `still showing "${forbidden}"`;
            return this.miss();
          }
          if (options.testId) {
            const shown = await browser.execute((id: string) => {
              const el = document.querySelector(`[data-testid="${id}"]`);
              return {
                present: el instanceof HTMLElement,
                text: (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
              };
            }, options.testId);
            if (!shown.present) {
              detail = `${options.testId} missing`;
              return this.miss();
            }
            if (options.testIdText && !shown.text.includes(options.testIdText)) {
              detail = `${options.testId} was "${shown.text}"`;
              return this.miss();
            }
          }
          return true;
        },
        { timeout: 30_000, interval: 250 }
      );
    } catch (error) {
      if (isDevtoolsDisconnect(error)) {
        await this.afterDrop();
        await this.expectState(options);
        return;
      }
      throw new Error(`Network switch did not land (${detail})`);
    }
  }

  async expectNoListbox() {
    const started = Date.now();
    while (Date.now() - started < 1_500) {
      const open = await browser.execute(
        () => document.querySelector('[role="listbox"]') instanceof HTMLElement
      );
      if (open) throw new Error('Stake network opened a list');
      await browser.pause(200);
    }
  }

  async expectChainGuardSwitchEnabled() {
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const button = document.querySelector('[data-testid="transaction-chain-guard-switch"]');
          return button instanceof HTMLButtonElement && !button.disabled;
        }),
      { timeout: 30_000, interval: 200, timeoutMsg: 'Chain guard switch stayed disabled' }
    );
  }

  async expectChainGuardGone() {
    await browser.waitUntil(
      () =>
        browser.execute(
          () => !(document.querySelector('[data-testid="transaction-chain-guard"]') instanceof HTMLElement)
        ),
      { timeout: 15_000, interval: 200, timeoutMsg: 'Chain guard stayed open' }
    );
  }

  async expectRewardsShell() {
    let detail = '';
    try {
      await browser.waitUntil(
        async () => {
          const snapshot = await browser.execute(() => {
            const marker = (id: string) =>
              document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement;
            if (marker('rewards-supply-card') || marker('rewards-position-card')) return '';
            return `${location.pathname}${location.search} skeleton=${marker('rewards-position-card-skeleton')}`;
          });
          if (snapshot) {
            detail = snapshot;
            return this.miss();
          }
          return true;
        },
        { timeout: 30_000, interval: 250 }
      );
    } catch (error) {
      if (isDevtoolsDisconnect(error)) {
        await this.afterDrop();
        await this.expectRewardsShell();
        return;
      }
      throw new Error(`Rewards card did not appear (${detail || 'not rendered'})`);
    }
  }

  private async connect() {
    await browser.waitUntil(
      async () => {
        if (/0x/.test(await this.chipText())) return true;
        try {
          await clickVisibleButton('Connect Batch Mock Wallet');
        } catch {
          return false;
        }
        const terms = $('[data-testid="terms-modal"]');
        if ((await terms.isExisting()) && (await terms.isDisplayed())) {
          await terms.$('[role="checkbox"]').click();
          await clickVisibleButton('Agree and continue');
        }
        return /0x/.test(await this.chipText());
      },
      { timeout: 90_000, interval: 500, timeoutMsg: 'Mock wallet did not connect' }
    );
  }

  private async waitForText(phrase: string, present: boolean) {
    await browser.waitUntil(
      async () => {
        const text = await browser.execute(() => (document.body?.innerText ?? '').replace(/\s+/g, ' '));
        return text.includes(phrase) === present;
      },
      {
        timeout: 20_000,
        interval: 200,
        timeoutMsg: present ? `Missing "${phrase}"` : `"${phrase}" stayed on screen`
      }
    );
  }

  private async miss() {
    await this.afterDrop();
    return false;
  }

  private async afterDrop() {
    if (!chromeWasJustRestored()) {
      this.replayed = false;
      return;
    }
    if (this.replayed || !this.replay) return;
    this.replayed = true;
    await this.replay();
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
