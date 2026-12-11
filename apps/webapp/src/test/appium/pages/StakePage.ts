import { $, browser } from '@wdio/globals';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { URL_SKY_INDEXER } from '@/hooks/constants';
import { STAKE_INDEXER_KEY, type StakeIndexerAnswers } from '../../e2e/utils/browserRpcShim';
import { SKY_FARM, SPK_FARM, USDS_FARM } from '../../e2e/utils/stakeOnChain';
import { resetRpcShim } from '../pageRpc';
import { chromeWasJustRestored, isDevtoolsDisconnect, visit } from '../visit';

/** Clicks by test id inside the page, so a control at the screen edge is still reached. */
const clickInPage = async (testId: string) => {
  const clicked = await browser.execute((id: string) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!(el instanceof HTMLElement)) return false;
    el.click();
    return true;
  }, testId);
  if (!clicked) throw new Error(`No element [data-testid="${testId}"] to click`);
};

const clickVisibleButton = async (label: string) => {
  const clicked = await browser.execute((name: string) => {
    const matches = [...document.querySelectorAll('button')].filter(el => {
      if (!(el instanceof HTMLButtonElement)) return false;
      return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === name;
    });
    const button = matches.find(el => el.getClientRects().length > 0) ?? matches[0];
    if (!(button instanceof HTMLElement)) return false;
    button.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`No visible button "${label}"`);
};

/**
 * Search keys the stake page keeps. It deletes the rest on arrival, including
 * the retired input_amount, linked_action, and reward. Listed here so this
 * process does not import the app module that reads Vite's env.
 */
const retainedSearch = new Set([
  'flow',
  'urn_index',
  'stake_tab',
  'tab',
  'network',
  'lang',
  'geo_module_stake',
  'geo_country'
]);

const MOBILE_CONSENT = encodeURIComponent(JSON.stringify({ posthog: false, google_analytics: false }));
const MOBILE_STAKE = '25000000';

/** Chrome or Safari on a phone, for /stake. Selectors stay here. */
export class StakePage {
  /** Indexer rows for the positions tab. A new Chrome session needs them written again. */
  private positionIndex: unknown[] | null = null;
  /** How far the open-position overlay got, so a restored session can rebuild it. */
  private takeoverProgress = { amount: false, borrow: false, delegate: false };
  async open() {
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    // Stake stays enabled when the geo lookup fails. The param still pins it,
    // and the visit before this one lands on "/" and forwards to Earn. On
    // Safari that forward can replace a stake navigation already in flight.
    const target = new URL('/stake?geo_module_stake=true', base).href;
    let detail = 'the page did not answer';
    try {
      await browser.waitUntil(
        async () => {
          try {
            const url = await browser.getUrl();
            if (!url.includes('/stake')) {
              await visit(target);
              detail = url;
              return false;
            }
            await browser.execute(() => localStorage.setItem('governance-migration-notice-shown', 'true'));
            if (await this.present('stake-product-page')) return true;
            const heading = await browser.execute(() =>
              (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 180)
            );
            detail = `${url} — ${heading}`;
            return false;
          } catch (error) {
            detail = error instanceof Error ? error.message : 'the page did not answer';
            return false;
          }
        },
        { timeout: 90_000, interval: 1_000 }
      );
    } catch {
      throw new Error(`Stake page did not appear (${detail})`);
    }
  }

  async connect() {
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
      { timeout: 90_000, interval: 1_000, timeoutMsg: 'Mock wallet did not connect' }
    );
  }

  /** The claimed pool account is funded with SKY on Ethereum. Stake runs there. */
  async gotoConnected() {
    await this.open();
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    await this.waitFor('stake-product-page', 30_000, 'Stake page did not appear on Tenderly Mainnet');
  }

  /**
   * Publish indexer answers before the next document loads. The page origin is
   * 127.0.0.1, which the indexer refuses, and a reload clears an in-page patch.
   */
  async publishIndexer(stakingUrns?: unknown[]) {
    const delegates = await this.loadDelegates();
    const answers: StakeIndexerAnswers = {
      rewards: [{ address: SKY_FARM }, { address: USDS_FARM }, { address: SPK_FARM }],
      delegates,
      ...(stakingUrns ? { stakingUrns } : {})
    };
    await browser.execute(
      (key: string, value: string) => {
        sessionStorage.setItem(key, value);
      },
      STAKE_INDEXER_KEY,
      JSON.stringify(answers)
    );
  }

  /** Reload so claimable and liquidation reads start clean, then reconnect. */
  async reloadConnected(stakingUrns?: unknown[]) {
    await this.publishIndexer(stakingUrns);
    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(base);
    await browser.pause(2_000);
    await this.open();
    await resetRpcShim();
    await this.connect();
    await this.switchChain('Tenderly Mainnet');
    await this.waitFor('stake-product-page', 30_000, 'Stake page did not appear after reload');
  }

  async switchChain(chainName: string) {
    await browser.execute(async (name: string) => {
      const trigger = window.__MOCK_SWITCH_CHAIN__;
      if (!trigger) throw new Error('Mock wallet switch hook is missing. Is VITE_USE_MOCK_WALLET on?');
      await trigger(name);
    }, chainName);
    await browser.waitUntil(
      async () => (await browser.execute(() => window.__MOCK_APP_CHAIN__?.().name)) === chainName,
      { timeout: 15_000, timeoutMsg: `Wallet did not switch to ${chainName}` }
    );
  }

  /** In-app navigation. A reload would drop the mock connection. */
  async deepLink(search = '') {
    const apply = () =>
      browser.execute((qs: string) => {
        const params = new URLSearchParams(window.location.search);
        const target = new URLSearchParams(qs);
        target.forEach((value, key) => params.set(key, value));
        const appRouter = (
          window as Window & {
            __APP_ROUTER__?: {
              navigate: (opts: { to: string; search: Record<string, string> }) => Promise<unknown>;
            };
          }
        ).__APP_ROUTER__;
        // The router's own navigate is what mounts the overlay. A pushState
        // updates the address bar on Safari and leaves the page where it was.
        if (appRouter) return appRouter.navigate({ to: '/stake', search: Object.fromEntries(params) });
        const next = params.toString();
        window.history.pushState({}, '', `/stake${next ? `?${next}` : ''}`);
        window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
      }, search);

    // The open flow clears its own params when the transaction succeeds. On
    // Safari that clear can land after this navigation and wipe it, so keep
    // putting the requested params back until they survive a beat.
    if (search) {
      // Retired keys (input_amount, linked_action, reward) are applied and then
      // deleted. Waiting for them to stay would time out on a URL that is correct.
      const wanted = [...new URLSearchParams(search)].filter(([key]) => retainedSearch.has(key));
      if (wanted.length === 0) {
        await apply();
      } else {
        let stable = false;
        let url = '';
        await browser
          .waitUntil(
            async () => {
              url = await browser.getUrl();
              let current = new URLSearchParams();
              try {
                current = new URL(url).searchParams;
              } catch {
                current = new URLSearchParams();
              }
              const stuck = wanted.every(([key, value]) => current.get(key) === value);
              if (!stuck) {
                stable = false;
                await apply();
                return false;
              }
              if (!stable) {
                stable = true;
                return false;
              }
              return true;
            },
            { timeout: 20_000, interval: 400 }
          )
          .catch(() => {
            throw new Error(`Stake link did not stay on the requested flow (${url})`);
          });
      }
    } else {
      await apply();
    }
    await this.waitFor('stake-product-page', 15_000, 'Stake page did not stay open');
  }

  async expectDestinationShell() {
    await this.waitFor('stake-tabs', 15_000, 'Stake tabs did not appear');
    await this.waitFor('stake-engine-card', 15_000, 'Staking engine card did not appear');
    await clickInPage('stake-tab-positions');
    await this.waitFor('stake-positions-empty', 15_000, 'Empty positions state did not appear');
    await this.waitFor('stake-open-position-cta', 15_000, 'Open position action did not appear');
  }

  async openPosition({ sky, usds, delegate = false }: { sky: string; usds?: string; delegate?: boolean }) {
    // The page is served from 127.0.0.1, which the indexer does not allow, so the
    // browser never receives the delegate rows. They are read here and handed across.
    if (delegate) await this.answerDelegateQueries();
    await this.deepLink('flow=open');
    await this.waitFor('stake-takeover', 15_000, 'Open position did not appear');
    await this.fill('stake-takeover-stake-amount', sky);

    if (usds) {
      // The switch stays disabled until the stake simulation clears the minimum.
      // A click before that is ignored, and Safari reaches it before the simulation does.
      await this.enableSwitch('stake-takeover-borrow-card-toggle');
      await this.waitEnabled('stake-takeover-borrow-amount', 60_000);
      await this.fill('stake-takeover-borrow-amount', usds);
    }

    if (delegate) {
      await this.enableDelegate();
      const picked = await browser.execute(() => {
        const row = document.querySelector('[data-testid^="stake-takeover-delegate-0x"]');
        if (!(row instanceof HTMLElement)) return false;
        row.click();
        return true;
      });
      if (!picked) throw new Error('No delegate to select');
    }

    await this.confirm('stake-takeover-confirm');
  }

  /** The empty-state promo card, rather than the flow=open deep link. */
  async openFromEmptyState() {
    await this.deepLink();
    await clickInPage('stake-tab-positions');
    await this.waitFor('stake-positions-empty', 15_000, 'Empty positions state did not appear');
    await clickInPage('stake-open-position-cta');
    await this.waitFor('stake-takeover', 15_000, 'Open position did not appear');
  }

  async fillStake(amount: string) {
    await this.fill('stake-takeover-stake-amount', amount);
  }

  async confirmOpen() {
    await this.confirm('stake-takeover-confirm');
  }

  async gotoManage(urnIndex: number) {
    await this.deepLink(`flow=manage&urn_index=${urnIndex}`);
    try {
      await this.waitFor('stake-position-details', 30_000, 'Position details did not appear');
    } catch (error) {
      throw new Error(`Position details did not appear (${await this.where()})`, { cause: error });
    }
  }

  /**
   * Phone hides the desktop actions panel. "Stake more SKY" fires the same
   * manage action as that panel's Manage position row.
   */
  async openManage(urnIndex: number) {
    await this.gotoManage(urnIndex);
    // The stake action replaces a skeleton once the vault read lands. Phone hides
    // the desktop row, so a box check on either one misses the other layout.
    await browser.waitUntil(
      () =>
        browser.execute(() => {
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
          return shown('stake-details-cta-stake') || shown('stake-manage-menu-manage');
        }),
      { timeout: 30_000, interval: 200, timeoutMsg: 'No manage action on the position' }
    );
    const clicked = await browser.execute(() => {
      const shown = (id: string) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!(el instanceof HTMLElement)) return null;
        let node: HTMLElement | null = el;
        while (node) {
          if (getComputedStyle(node).display === 'none') return null;
          node = node.parentElement;
        }
        return el;
      };
      const target = shown('stake-details-cta-stake') ?? shown('stake-manage-menu-manage');
      if (!target) return false;
      target.click();
      return true;
    });
    if (!clicked) throw new Error('No manage action on the position');
    await this.waitFor('stake-manage-takeover', 30_000, 'Manage sheet did not appear');
  }

  async expectBorrowMode() {
    await this.expectPressed('stake-manage-borrow-card-mode-borrow');
  }

  async fillManageBorrow(amount: string) {
    await this.waitEnabled('stake-manage-borrow-amount', 30_000);
    await this.fill('stake-manage-borrow-amount', amount);
  }

  async confirmManage() {
    await this.confirm('stake-manage-confirm');
  }

  async expectStaked(amount: string) {
    let page = '';
    await browser
      .waitUntil(
        async () => {
          page = await browser.execute(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim());
          return page.includes(amount);
        },
        { timeout: 30_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Staked amount ${amount} was not shown. Page was "${page.slice(0, 400)}"`);
      });
  }

  async expectDelegate(linked: boolean) {
    if (linked) {
      await this.waitFor('stake-position-delegate-link', 30_000, 'Delegate link did not appear');
      return;
    }
    const started = Date.now();
    let linkedNow = false;
    await browser.waitUntil(
      async () => {
        linkedNow = await this.present('stake-position-delegate-link');
        return linkedNow || Date.now() - started >= 10_000;
      },
      { timeout: 15_000, interval: 250 }
    );
    if (linkedNow) throw new Error('A delegate link appeared');
  }

  /** Desktop shows the actions row. Phone shows the details footer instead. */
  async expectManageEntry() {
    await browser.waitUntil(
      () =>
        browser.execute(() => {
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
          return shown('stake-manage-menu-manage') || shown('stake-details-cta-manage');
        }),
      { timeout: 30_000, interval: 200, timeoutMsg: 'Manage entry did not appear' }
    );
  }

  async expectTakeover() {
    await this.waitFor('stake-takeover', 15_000, 'Open position did not appear');
  }

  async expectStakeAmount(value: string) {
    await this.expectTakeover();
    let actual = '';
    await browser
      .waitUntil(
        async () => {
          actual = await browser.execute(() => {
            const el = document.querySelector('[data-testid="stake-takeover-stake-amount"]');
            return el instanceof HTMLInputElement ? el.value : '';
          });
          return actual === value;
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Stake amount was "${actual}"`);
      });
  }

  async enableBorrow() {
    await this.enableSwitch('stake-takeover-borrow-card-toggle');
  }

  /** The switch reports checked, then the fetched rows mount. */
  private async answerDelegateQueries() {
    const delegates = await this.loadDelegates();
    await browser.execute(rows => {
      const view = window as Window & {
        __stakeDelegates?: typeof rows;
        __stakeDelegateFetch?: boolean;
      };
      view.__stakeDelegates = rows;
      if (view.__stakeDelegateFetch) return;
      view.__stakeDelegateFetch = true;
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const request = input instanceof Request ? input : null;
        const url =
          request?.url ?? (typeof input === 'string' ? input : input instanceof URL ? input.href : '');
        let body = typeof init?.body === 'string' ? init.body : '';
        if (!body && request) body = await request.clone().text();
        if (url.includes('/indexer/') && body.includes('delegates: Delegate')) {
          const listed = body.includes('delegations(') ? [] : (view.__stakeDelegates ?? []);
          return new Response(JSON.stringify({ data: { delegates: listed } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return original(input, init);
      };
    }, delegates);
  }

  private async loadDelegates() {
    try {
      const response = await fetch(`${URL_SKY_INDEXER}/${TENDERLY_CHAIN_ID}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: `{ delegates: Delegate(where: { _and: [{ chainId: { _eq: ${TENDERLY_CHAIN_ID} } }, { version: { _eq: "3" } }] }, limit: 5, order_by: { totalDelegated: desc }) { address blockTimestamp ownerAddress delegators totalDelegated } }`
        })
      });
      const body = (await response.json()) as {
        data?: {
          delegates?: {
            address: string;
            blockTimestamp: string;
            ownerAddress: string;
            delegators: number;
            totalDelegated: string;
          }[];
        };
      };
      const rows = body.data?.delegates ?? [];
      if (rows.length === 0) throw new Error('The indexer returned no delegates');
      return rows;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(message.replace(/https?:\/\/\S+/g, 'the indexer'), { cause: error });
    }
  }

  private async enableSwitch(testId: string) {
    await browser.waitUntil(
      () =>
        browser.execute((id: string) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          return el instanceof HTMLButtonElement && !el.disabled;
        }, testId),
      { timeout: 60_000, interval: 200, timeoutMsg: `${testId} stayed disabled` }
    );
    const alreadyOn = await browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el?.getAttribute('data-state') === 'checked';
    }, testId);
    if (alreadyOn) return;
    await clickInPage(testId);
    await browser.waitUntil(
      () =>
        browser.execute((id: string) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          return el?.getAttribute('data-state') === 'checked';
        }, testId),
      { timeout: 5_000, interval: 200, timeoutMsg: `${testId} did not turn on` }
    );
  }

  private async enableDelegate() {
    await this.enableSwitch('stake-takeover-delegate-card-toggle');
    let card = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => {
            const root = document.querySelector('[data-testid="stake-takeover-delegate-card"]');
            const list = document.querySelector('[data-testid="stake-takeover-delegate-list"]');
            return {
              open: list instanceof HTMLElement,
              card: (root?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
            };
          });
          card = state.card;
          return state.open;
        },
        { timeout: 30_000, interval: 250 }
      )
      .catch(() => {
        throw new Error(`Delegate list did not appear. Card was "${card}"`);
      });
  }

  async fillBorrow(amount: string) {
    await this.waitEnabled('stake-takeover-borrow-amount', 60_000);
    await this.fill('stake-takeover-borrow-amount', amount);
  }

  /** Typing a larger borrow moves the risk slider once the vault simulation settles. */
  async expectSliderFollows(nextBorrow: string) {
    await this.waitFor('stake-takeover-borrow-slider', 15_000, 'Borrow slider did not appear');
    const initial = await this.sliderValue();
    if (initial === null) throw new Error('Borrow slider has no value');
    await this.fill('stake-takeover-borrow-amount', nextBorrow);
    let latest: number | null = initial;
    await browser
      .waitUntil(
        async () => {
          latest = await this.sliderValue();
          return latest !== null && latest > initial;
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Borrow slider stayed at ${latest}`);
      });
  }

  async expectRiskPill() {
    await this.waitFor('stake-takeover-risk-pill', 15_000, 'Risk pill did not appear');
  }

  async expectManageTakeover() {
    try {
      await this.waitFor('stake-manage-takeover', 30_000, 'Manage sheet did not appear');
    } catch (error) {
      throw new Error(`Manage sheet did not appear (${await this.where()})`, { cause: error });
    }
  }

  async expectWithdrawAndRepay() {
    await this.expectPressed('stake-manage-stake-card-mode-withdraw');
    await this.expectPressed('stake-manage-borrow-card-mode-repay');
  }

  async expectOverview() {
    await clickInPage('stake-tab-overview');
    await this.waitFor('stake-overview-links', 15_000, 'Overview links did not appear');
  }

  /** The cookie banner covers the phone footer. Seed it before the next load. */
  async prepareMobile() {
    await this.seedMobileConsent();
  }

  /**
   * Full-screen overlay, 12px card inset, 22px amount, and a 48px Confirm.
   * Playwright locks the window to 393×1292; the phone's own viewport is the measure.
   */
  async expectMobileTakeover() {
    this.takeoverProgress = { amount: false, borrow: false, delegate: false };
    let published: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.publishIndexer();
        published = true;
        break;
      } catch (error) {
        published = error;
        if (attempt < 2) await browser.pause(2_000);
      }
    }
    if (published !== true) {
      const message = published instanceof Error ? published.message : 'Delegate list did not load';
      throw new Error(message.replace(/https?:\/\/\S+/g, 'the indexer'), { cause: published });
    }
    const show = async () => {
      await this.restoreTakeover();
      await this.expectTakeoverFillsScreen();
      await this.expectStakeCardInset();
      await this.expectAmountFont();
      await this.fillStakeAmount();
      await this.enableBorrow();
      this.takeoverProgress.borrow = true;
      await this.waitFor('stake-takeover-min-stake', 30_000, 'Minimum stake did not appear');
      await this.enableDelegate();
      this.takeoverProgress.delegate = true;
      await this.expectConfirmReachable();
    };
    try {
      await show();
    } catch (error) {
      if (!isDevtoolsDisconnect(error)) throw error;
      await show();
    }
  }

  /** The 25% chip fills the amount, and Borrow collapses when toggled off. */
  async expectMobilePercentChips() {
    const loadBalance = async () => {
      let balance = '';
      await browser
        .waitUntil(
          async () => {
            balance = await browser.execute(() => (document.body?.innerText ?? '').replace(/\s+/g, ' '));
            return /Balance: [\d,.]+ SKY/.test(balance);
          },
          { timeout: 30_000, interval: 300 }
        )
        .catch((error: unknown) => {
          if (isDevtoolsDisconnect(error)) throw error;
          throw new Error('SKY balance did not load');
        });
    };
    const finish = async () => {
      const chip = await this.box('stake-takeover-stake-amount-percent-25');
      if (!chip || Math.abs(chip.height - 32) > 1) {
        throw new Error(`25% chip was ${chip ? chip.height : 'missing'}px tall`);
      }
      await clickInPage('stake-takeover-stake-amount-percent-25');
      await this.expectStakeAmountFilled();
      await this.enableSwitch('stake-takeover-borrow-card-toggle');
      await this.waitFor('stake-takeover-borrow-amount', 30_000, 'Borrow amount did not appear');
      await clickInPage('stake-takeover-borrow-card-toggle');
      await browser.waitUntil(async () => !(await this.shown('stake-takeover-borrow-amount')), {
        timeout: 15_000,
        interval: 200,
        timeoutMsg: 'Borrow amount stayed visible'
      });
    };
    try {
      await this.restoreTakeover();
      await loadBalance();
      await finish();
    } catch (error) {
      if (!isDevtoolsDisconnect(error)) throw error;
      await this.restoreTakeover();
      await loadBalance();
      await finish();
    }
  }

  /** Promo card above the chart, and the Governance link spans the phone. */
  async expectMobileOverview() {
    await this.deepLink();
    let detail = '';
    let restored = false;
    await browser
      .waitUntil(
        async () => {
          try {
            if (!chromeWasJustRestored()) restored = false;
            else if (!restored) {
              restored = true;
              await this.prepareMobile();
              await this.open();
              if (!(await this.connected())) await this.connect();
              await this.deepLink();
              return false;
            }
            if (!(await this.present('stake-product-page'))) return false;
            const engine = await this.box('stake-engine-card');
            const chart = await this.box('stake-rate-chart');
            const governance = await this.governanceBox();
            if (!engine || !chart || !governance) {
              detail = `engine=${Boolean(engine)} chart=${Boolean(chart)} governance=${Boolean(governance)}`;
              return false;
            }
            const wide = governance.width > Math.min(300, governance.innerWidth * 0.75);
            detail = `engineY=${engine.y} chartY=${chart.y} link=${governance.width}px`;
            return engine.y < chart.y && wide;
          } catch (error) {
            if (!isDevtoolsDisconnect(error)) throw error;
            return false;
          }
        },
        { timeout: 30_000, interval: 300 }
      )
      .catch(() => {
        throw new Error(`Overview did not match the phone comp (${detail})`);
      });
  }

  /** Subgraph rows for the positions tab. Remembered so a new Chrome session can publish them again. */
  async publishPositionIndex(stakingUrns: unknown[]) {
    this.positionIndex = stakingUrns;
    const answers: StakeIndexerAnswers = {
      rewards: [{ address: SKY_FARM }, { address: USDS_FARM }, { address: SPK_FARM }],
      delegates: [],
      stakingUrns
    };
    await browser.execute(
      (key: string, value: string) => {
        sessionStorage.setItem(key, value);
      },
      STAKE_INDEXER_KEY,
      JSON.stringify(answers)
    );
  }

  /**
   * Summary, then Active positions, then My activity. Show inactive reveals the
   * emptied urn, and Details opens the manage sheet.
   */
  async expectMobilePositions() {
    await this.restorePositions();
    await this.expectPositionOrder();
    await this.expectInactiveToggle();
    await this.expectPositionDetails();
  }

  /** The same stake, borrow, and delegate journey, reopened if the session dies before Confirm. */
  async expectMobilePositionOpened() {
    try {
      await this.openPosition({ sky: MOBILE_STAKE, usds: '38000', delegate: true });
    } catch (error) {
      if (!isDevtoolsDisconnect(error)) throw error;
      await this.prepareMobile();
      await this.gotoConnected();
      await this.gotoManage(0);
      if (!(await this.present('stake-position-details'))) {
        await this.openPosition({ sky: MOBILE_STAKE, usds: '38000', delegate: true });
      }
    }
    try {
      await this.gotoManage(0);
      await this.expectStaked('25,000,000');
      await this.expectDelegate(true);
    } catch (error) {
      if (!isDevtoolsDisconnect(error)) throw error;
      await this.gotoManage(0);
      await this.expectStaked('25,000,000');
      await this.expectDelegate(true);
    }
  }

  /** A non-numeric urn index leaves the destination shell up and opens nothing. */
  async expectJunkUrnIgnored() {
    await this.deepLink('flow=manage&urn_index=abc');
    if (await this.present('stake-position-details')) {
      throw new Error('Position details opened for a junk urn');
    }
    await this.waitFor('stake-tabs', 15_000, 'Stake tabs did not appear');
  }

  async fillManageStake(amount: string) {
    await this.waitEnabled('stake-manage-stake-amount', 30_000);
    await this.fill('stake-manage-stake-amount', amount);
  }

  /** A withdraw the position can take: no amount error, and Confirm is enabled. */
  async expectManageWithdrawAllowed() {
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const error = document.querySelector('[data-testid="stake-manage-stake-amount-error"]');
          const confirm = document.querySelector('[data-testid="stake-manage-confirm"]');
          return !(error instanceof HTMLElement) && confirm instanceof HTMLButtonElement && !confirm.disabled;
        }),
      { timeout: 30_000, interval: 200, timeoutMsg: 'Withdraw confirm stayed disabled' }
    );
  }

  /** The capped-OSM guard: the amount error names the liquidation, and Confirm stays off. */
  async expectManageWithdrawBlocked(fragment: string) {
    let text = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => {
            const error = document.querySelector('[data-testid="stake-manage-stake-amount-error"]');
            const confirm = document.querySelector('[data-testid="stake-manage-confirm"]');
            return {
              text: (error?.textContent ?? '').replace(/\s+/g, ' ').trim(),
              disabled: confirm instanceof HTMLButtonElement && confirm.disabled
            };
          });
          text = state.text;
          return state.disabled && state.text.includes(fragment);
        },
        { timeout: 30_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Withdraw was not blocked. Amount error was "${text}"`);
      });
  }

  async withdrawMode() {
    await clickInPage('stake-manage-stake-card-mode-withdraw');
  }

  async expectWithdrawMode() {
    await this.expectPressed('stake-manage-stake-card-mode-withdraw');
  }

  async expectRepayMode() {
    await this.expectPressed('stake-manage-borrow-card-mode-repay');
  }

  /** 100% of the staked SKY. The chip stays disabled until that balance resolves. */
  async withdrawAll() {
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const el = document.querySelector('[data-testid="stake-manage-stake-amount-percent-100"]');
          return el instanceof HTMLButtonElement && !el.disabled;
        }),
      { timeout: 30_000, interval: 200, timeoutMsg: 'Withdraw 100% chip stayed disabled' }
    );
    await clickInPage('stake-manage-stake-amount-percent-100');
  }

  /** A debt-free position offers the borrow card as a toggle again. */
  async expectBorrowToggle() {
    await this.waitFor('stake-manage-borrow-card-toggle', 15_000, 'Borrow toggle did not appear');
  }

  /**
   * An emptied urn shows the Inactive chip and a Reopen action. Close position
   * is disabled, and there is no withdraw row. Phone keeps those rows in the
   * manage sheet.
   */
  async expectInactivePosition() {
    await this.waitFor('stake-position-inactive-chip', 30_000, 'Inactive chip did not appear');
    await browser.waitUntil(
      async () =>
        (await this.isShown('stake-details-cta-reopen')) || (await this.isShown('stake-manage-cta-reopen')),
      { timeout: 30_000, interval: 200, timeoutMsg: 'Reopen action did not appear' }
    );

    let closeId = 'stake-manage-menu-close-position';
    if (!(await this.isShown(closeId))) {
      await clickInPage('stake-details-cta-manage');
      closeId = 'stake-manage-menu-close-position-sheet';
      await browser.waitUntil(() => this.isShown(closeId), {
        timeout: 15_000,
        interval: 200,
        timeoutMsg: 'Close position row did not appear'
      });
    }

    const disabled = await browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el instanceof HTMLButtonElement && el.disabled;
    }, closeId);
    if (!disabled) throw new Error('Close position stayed enabled on an empty position');

    const withdraw = await browser.execute(
      () =>
        document.querySelector('[data-testid="stake-manage-menu-withdraw"]') instanceof HTMLElement ||
        document.querySelector('[data-testid="stake-manage-menu-withdraw-sheet"]') instanceof HTMLElement
    );
    if (withdraw) throw new Error('A withdraw row appeared on an empty position');
  }

  async repayMode() {
    await clickInPage('stake-manage-borrow-card-mode-repay');
  }

  /** A debt-free position keeps the borrow card collapsed until this is turned on. */
  async enableManageBorrow() {
    await this.enableSwitch('stake-manage-borrow-card-toggle');
    await this.waitEnabled('stake-manage-borrow-amount', 60_000);
  }

  async expectDustGap() {
    let page = '';
    await browser
      .waitUntil(
        async () => {
          page = await browser.execute(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim());
          return /needs at least .* USDS of debt to stay open/.test(page);
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Dust-gap copy did not appear. Page was "${page.slice(0, 400)}"`);
      });
    const disabled = await browser.execute(() => {
      const el = document.querySelector('[data-testid="stake-manage-confirm"]');
      return el instanceof HTMLButtonElement && el.disabled;
    });
    if (!disabled) throw new Error('Repay confirm stayed enabled inside the dust gap');
  }

  /**
   * 100% of the debt, staged as wipe-all. The chip stays disabled until that
   * debt resolves, and a click before then does not change the amount.
   */
  async repayMax() {
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const el = document.querySelector('[data-testid="stake-manage-borrow-amount-chip-max"]');
          return el instanceof HTMLButtonElement && !el.disabled;
        }),
      { timeout: 30_000, interval: 200, timeoutMsg: 'Repay 100% chip stayed disabled' }
    );
    await clickInPage('stake-manage-borrow-amount-chip-max');
  }

  /** Phone keeps claim and change-delegate in the details menu. Desktop shows them in the panel. */
  async openClaim() {
    await this.clickAction('stake-manage-cta-claim');
    await this.waitFor('stake-claim-form', 15_000, 'Claim form did not appear');
    await this.waitFor('stake-claim-reward-sky', 30_000, 'SKY reward did not appear');
  }

  async claimRewards() {
    await this.clickEnabledLabel('Claim');
    await this.expectSuccess();
  }

  async claimAndRestake() {
    await this.waitFor('stake-claim-reward-sky', 30_000, 'SKY reward did not appear');
    await this.clickEnabledLabel('Claim & Restake SKY');
    await this.expectSuccess();
  }

  async changeDelegate() {
    await this.clickAction('stake-manage-menu-change-delegate');
    if (await this.present('stake-manage-takeover')) {
      throw new Error('Change delegate opened the manage sheet');
    }
    await this.waitFor('stake-manage-delegate-list', 15_000, 'Delegate list did not appear');
    const picked = await browser.execute(() => {
      const row = document.querySelector('[data-testid^="stake-manage-delegate-0x"][aria-pressed="false"]');
      if (!(row instanceof HTMLElement)) return false;
      row.click();
      return true;
    });
    if (!picked) throw new Error('No other delegate to select');
    await this.clickEnabledLabel('Change');
    await this.expectSuccess();
  }

  async expectPostMortem() {
    await this.waitFor('stake-postmortem-modal', 30_000, 'Liquidation recovery did not appear');
  }

  async claimRecovery() {
    // The free-SKY bundle can prepare before the farm list arrives. Wait until
    // both minted rewards are on the card, then send the one bundle.
    let detail = '';
    await browser
      .waitUntil(
        async () => {
          const state = await browser.execute(() => {
            const panel = document.querySelector('[data-testid="stake-postmortem-claimable-rewards"]');
            const cta = document.querySelector('[data-testid="stake-postmortem-claim-cta"]');
            return {
              text: (panel?.textContent ?? '').replace(/\s+/g, ' ').trim(),
              enabled: cta instanceof HTMLButtonElement && !cta.disabled
            };
          });
          detail = state.text;
          return state.enabled && /SKY/.test(state.text) && /USDS/.test(state.text);
        },
        { timeout: 60_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Recovery claim was not ready. Rewards were "${detail}"`);
      });
    await clickInPage('stake-postmortem-claim-cta');
    await this.expectSuccess();
  }

  private async clickAction(testId: string) {
    const sheetId = `${testId}-sheet`;
    await browser.waitUntil(
      () =>
        browser.execute(
          (id: string, sheet: string) => {
            const shown = (target: string) => {
              const el = document.querySelector(`[data-testid="${target}"]`);
              if (!(el instanceof HTMLElement)) return false;
              let node: HTMLElement | null = el;
              while (node) {
                if (getComputedStyle(node).display === 'none') return false;
                node = node.parentElement;
              }
              return true;
            };
            return shown(id) || shown(sheet) || shown('stake-details-cta-manage');
          },
          testId,
          sheetId
        ),
      { timeout: 30_000, interval: 200, timeoutMsg: `${testId} did not appear` }
    );
    const target = (await this.isShown(testId)) ? testId : sheetId;
    if (target === sheetId && !(await this.isShown(sheetId))) {
      await clickInPage('stake-details-cta-manage');
      await browser.waitUntil(() => this.isShown(sheetId), {
        timeout: 15_000,
        interval: 200,
        timeoutMsg: `${sheetId} did not appear`
      });
    }
    // Claim stays disabled until the farm reads land. A click before that is ignored.
    await browser.waitUntil(
      () =>
        browser.execute((id: string) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          if (!(el instanceof HTMLElement)) return false;
          let node: HTMLElement | null = el;
          while (node) {
            if (getComputedStyle(node).display === 'none') return false;
            node = node.parentElement;
          }
          return !(el instanceof HTMLButtonElement) || !el.disabled;
        }, target),
      { timeout: 60_000, interval: 200, timeoutMsg: `${target} stayed disabled` }
    );
    await clickInPage(target);
  }

  private async clickEnabledLabel(label: string) {
    await browser.waitUntil(
      () =>
        browser.execute((name: string) => {
          const shown = (el: HTMLElement) => {
            let node: HTMLElement | null = el;
            while (node) {
              if (getComputedStyle(node).display === 'none') return false;
              node = node.parentElement;
            }
            return true;
          };
          return [...document.querySelectorAll('button')].some(el => {
            if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
            if ((el.textContent ?? '').replace(/\s+/g, ' ').trim() !== name) return false;
            return shown(el);
          });
        }, label),
      { timeout: 60_000, interval: 200, timeoutMsg: `${label} stayed disabled` }
    );
    const clicked = await browser.execute((name: string) => {
      const shown = (el: HTMLElement) => {
        let node: HTMLElement | null = el;
        while (node) {
          if (getComputedStyle(node).display === 'none') return false;
          node = node.parentElement;
        }
        return true;
      };
      const button = [...document.querySelectorAll('button')].find(el => {
        if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
        if ((el.textContent ?? '').replace(/\s+/g, ' ').trim() !== name) return false;
        return shown(el);
      });
      if (!(button instanceof HTMLButtonElement)) return false;
      button.click();
      return true;
    }, label);
    if (!clicked) throw new Error(`No enabled button "${label}"`);
  }

  private async isShown(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (!(el instanceof HTMLElement)) return false;
      let node: HTMLElement | null = el;
      while (node) {
        if (getComputedStyle(node).display === 'none') return false;
        node = node.parentElement;
      }
      return true;
    }, testId);
  }

  private async fill(testId: string, amount: string) {
    const set = await browser.execute(
      (id: string, next: string) => {
        const field = document.querySelector(`[data-testid="${id}"]`);
        if (!(field instanceof HTMLInputElement) || field.disabled) return false;
        const tracker = (
          field as HTMLInputElement & { _valueTracker?: { setValue: (current: string) => void } }
        )._valueTracker;
        tracker?.setValue('__');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, next);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      },
      testId,
      amount
    );
    if (!set) throw new Error(`Amount field ${testId} was not ready`);
  }

  private async confirm(testId: string) {
    let detail = '';
    const ready = await browser
      .waitUntil(
        async () => {
          const state = await browser.execute((id: string) => {
            const el = document.querySelector(`[data-testid="${id}"]`);
            const root = el?.closest('[data-testid$="-takeover"]') ?? document;
            const alerts = [...root.querySelectorAll('[role="alert"]')]
              .map(node => (node.textContent ?? '').replace(/\s+/g, ' ').trim())
              .filter(text => text.length > 0);
            const amount = [...root.querySelectorAll('input')].find(
              (node): node is HTMLInputElement => node instanceof HTMLInputElement && node.value.length > 0
            );
            return {
              enabled: el instanceof HTMLButtonElement && !el.disabled,
              present: el instanceof HTMLButtonElement,
              amount: amount?.value ?? '',
              alerts: alerts.slice(0, 2).join(' | ')
            };
          }, testId);
          detail = [
            state.present ? 'present' : 'missing',
            state.enabled ? 'enabled' : 'disabled',
            state.amount ? `amount=${state.amount}` : 'amount empty',
            state.alerts
          ]
            .filter(part => part.length > 0)
            .join(', ');
          return state.enabled;
        },
        { timeout: 60_000, interval: 500 }
      )
      .then(() => true)
      .catch(() => false);
    if (!ready) throw new Error(`${testId} stayed disabled (${detail})`);
    await clickInPage(testId);
    await this.expectSuccess();
  }

  private async expectSuccess() {
    let toast = '';
    await browser
      .waitUntil(
        async () => {
          toast = await browser.execute(() =>
            [...document.querySelectorAll('[data-testid="transaction-success-toast"]')]
              .map(el => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
              .join('\n')
          );
          return toast.length > 0;
        },
        { timeout: 90_000, interval: 500 }
      )
      .catch(() => {
        throw new Error(`No success toast. Toast was "${toast}"`);
      });
    await browser.execute(() => {
      const button = document.querySelector('button[aria-label="Close notification"]');
      if (button instanceof HTMLElement) button.click();
    });
    await browser.waitUntil(
      async () =>
        !(await browser.execute(
          () => document.querySelector('[data-testid="transaction-success-toast"]') instanceof HTMLElement
        )),
      { timeout: 10_000, interval: 200, timeoutMsg: 'Success toast stayed open' }
    );
  }

  private async expectPressed(testId: string) {
    let pressed = '';
    await browser
      .waitUntil(
        async () => {
          pressed = await browser.execute((id: string) => {
            const el = document.querySelector(`[data-testid="${id}"]`);
            return el?.getAttribute('aria-pressed') ?? '';
          }, testId);
          return pressed === 'true';
        },
        { timeout: 30_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`${testId} was not pressed (aria-pressed="${pressed}")`);
      });
  }

  private async sliderValue() {
    return browser.execute(() => {
      const thumb = document.querySelector('[data-testid="stake-takeover-borrow-slider"] [role="slider"]');
      const raw = thumb?.getAttribute('aria-valuenow');
      if (raw === null || raw === undefined || raw === '') return null;
      return Number(raw);
    });
  }

  private async seedMobileConsent() {
    await browser.execute((value: string) => {
      document.cookie = `sky_consent=${value}; path=/; max-age=31536000; SameSite=Lax`;
    }, MOBILE_CONSENT);
  }

  private async connected() {
    return /0x/.test(await this.chipText());
  }

  /** One open overlay. A restored session is logged out, so connect again and refill what was entered. */
  private async restoreTakeover() {
    await this.seedMobileConsent();
    if (!(await this.present('stake-takeover')) || chromeWasJustRestored()) {
      if (!(await this.present('stake-product-page')) || chromeWasJustRestored()) {
        await this.open();
        if (!(await this.connected())) await this.connect();
      }
      await this.deepLink('flow=open');
    }
    if (this.takeoverProgress.amount) await this.fill('stake-takeover-stake-amount', MOBILE_STAKE);
    if (this.takeoverProgress.borrow) await this.enableSwitch('stake-takeover-borrow-card-toggle');
    if (this.takeoverProgress.delegate) await this.enableSwitch('stake-takeover-delegate-card-toggle');
  }

  private async fillStakeAmount() {
    await this.fill('stake-takeover-stake-amount', MOBILE_STAKE);
    this.takeoverProgress.amount = true;
  }

  private async expectTakeoverFillsScreen() {
    const box = await this.box('stake-takeover');
    if (!box || Math.abs(box.width - box.innerWidth) > 2 || Math.abs(box.height - box.innerHeight) > 2) {
      throw new Error(
        box
          ? `Takeover was ${Math.round(box.width)}×${Math.round(box.height)} in a ${box.innerWidth}×${box.innerHeight} viewport`
          : 'Takeover was not on screen'
      );
    }
  }

  private async expectStakeCardInset() {
    const box = await this.box('stake-takeover-stake-card');
    if (!box) throw new Error('Stake card was not on screen');
    const capped = box.innerWidth > 634;
    const expectedX = capped ? (box.innerWidth - 610) / 2 : 12;
    const expectedWidth = capped ? 610 : box.innerWidth - 24;
    if (Math.abs(box.x - expectedX) > 2 || Math.abs(box.width - expectedWidth) > 2) {
      throw new Error(
        `Stake card was x=${Math.round(box.x)} width=${Math.round(box.width)} in a ${box.innerWidth}px viewport`
      );
    }
  }

  private async expectAmountFont() {
    const box = await this.box('stake-takeover-stake-amount');
    if (!box || box.fontSize !== '22px') {
      throw new Error(`Stake amount was ${box?.fontSize ?? 'missing'}`);
    }
  }

  private async expectConfirmReachable() {
    let detail = '';
    let restored = false;
    await browser
      .waitUntil(
        async () => {
          try {
            if (!chromeWasJustRestored()) restored = false;
            else if (!restored) {
              restored = true;
              await this.restoreTakeover();
              return false;
            }
            detail = await browser.execute(() => {
              const scroller = document.querySelector('[data-testid="stake-takeover"] .overflow-y-auto');
              if (scroller instanceof HTMLElement) scroller.scrollTop = scroller.scrollHeight;
              const button = document.querySelector('[data-testid="stake-takeover-confirm"]');
              if (!(button instanceof HTMLElement)) return 'missing';
              const rect = button.getBoundingClientRect();
              const seen = rect.top < window.innerHeight && rect.bottom > 0;
              return seen ? '' : `top=${Math.round(rect.top)}`;
            });
            return detail === '';
          } catch (error) {
            if (!isDevtoolsDisconnect(error)) throw error;
            return false;
          }
        },
        { timeout: 20_000, interval: 300 }
      )
      .catch((error: unknown) => {
        if (isDevtoolsDisconnect(error)) throw error;
        throw new Error(`Confirm was not reachable (${detail || 'missing'})`);
      });
    const box = await this.box('stake-takeover-confirm');
    if (!box || Math.abs(box.height - 48) > 1) {
      throw new Error(`Confirm was ${box ? Math.round(box.height) : 'missing'}px tall`);
    }
  }

  private async expectStakeAmountFilled() {
    let value = '';
    await browser
      .waitUntil(
        async () => {
          value = await browser.execute(() => {
            const field = document.querySelector('[data-testid="stake-takeover-stake-amount"]');
            return field instanceof HTMLInputElement ? field.value : '';
          });
          return value.replace(/,/g, '').length > 0;
        },
        { timeout: 15_000, interval: 200 }
      )
      .catch(() => {
        throw new Error(`Stake amount stayed "${value}"`);
      });
  }

  private async restorePositions() {
    if (this.positionIndex) await this.publishPositionIndex(this.positionIndex);
    await this.seedMobileConsent();
    await this.open();
    if (!(await this.connected())) await this.connect();
    await this.deepLink('tab=positions');
  }

  private async expectPositionOrder() {
    let detail = '';
    let restored = false;
    await browser
      .waitUntil(
        async () => {
          try {
            if (!chromeWasJustRestored()) restored = false;
            else if (!restored) {
              restored = true;
              await this.restorePositions();
              return false;
            }
            const order = await this.positionOrder();
            detail = order.detail;
            return order.ready;
          } catch (error) {
            if (!isDevtoolsDisconnect(error)) throw error;
            await this.restorePositions();
            return false;
          }
        },
        { timeout: 45_000, interval: 400 }
      )
      .catch(() => {
        throw new Error(`Positions did not stack (${detail})`);
      });
  }

  private async expectInactiveToggle() {
    let shown = false;
    let restored = false;
    await browser.waitUntil(
      async () => {
        if (!chromeWasJustRestored()) restored = false;
        else if (!restored) {
          restored = true;
          shown = false;
          await this.restorePositions();
          return false;
        }
        if (await this.present('stake-show-inactive-unavailable')) {
          throw new Error('Inactive positions could not be listed');
        }
        const count = await this.detailsCount();
        if (!shown) {
          if (count < 4) return false;
          await clickInPage('stake-show-inactive-toggle');
          shown = true;
          return false;
        }
        return count === 5;
      },
      { timeout: 30_000, interval: 400, timeoutMsg: 'Show inactive did not reveal the emptied urn' }
    );
    await clickInPage('stake-show-inactive-toggle');
    await browser.waitUntil(async () => (await this.detailsCount()) === 4, {
      timeout: 15_000,
      interval: 200,
      timeoutMsg: 'Hide inactive left the emptied urn on screen'
    });
  }

  private async expectPositionDetails() {
    const opened = await browser.execute(() => {
      const row = document.querySelector('[data-testid="stake-position-row-0"]');
      const button = [...(row?.querySelectorAll('button') ?? [])].find(
        el => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Details'
      );
      if (!(button instanceof HTMLElement)) return false;
      button.click();
      return true;
    });
    if (!opened) throw new Error('No Details button on the first position');
    await this.waitFor('stake-position-details', 30_000, 'Position details did not appear');
    const footer = await browser.waitUntil(
      async () =>
        (await this.shown('stake-details-cta-stake')) || (await this.shown('stake-details-cta-reopen')),
      { timeout: 30_000, interval: 300, timeoutMsg: 'Position footer did not appear' }
    );
    if (!footer) throw new Error('Position footer did not appear');
    await clickInPage('stake-details-cta-manage');
    await this.waitFor('stake-manage-sheet', 15_000, 'Manage sheet did not appear');
    await browser.waitUntil(
      async () =>
        ((await this.shown('stake-manage-menu-manage-sheet')) ||
          (await this.shown('stake-manage-menu-claim-sheet'))) &&
        ((await this.shown('stake-manage-cta-claim-sheet')) ||
          (await this.shown('stake-manage-cta-reopen-sheet'))),
      { timeout: 15_000, interval: 200, timeoutMsg: 'Manage sheet menu did not appear' }
    );
    await clickInPage('stake-manage-sheet-close');
    await browser.waitUntil(async () => !(await this.shown('stake-manage-sheet')), {
      timeout: 15_000,
      interval: 200,
      timeoutMsg: 'Manage sheet stayed open'
    });
    if (!(await this.shown('stake-position-details')))
      throw new Error('Position details closed with the sheet');
    await clickInPage('stake-position-details-close');
  }

  private async positionOrder() {
    return browser.execute(() => {
      const box = (id: string) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!(el instanceof HTMLElement) || el.getClientRects().length === 0) return null;
        return el.getBoundingClientRect().y;
      };
      const heading = (name: string) => {
        const el = [...document.querySelectorAll('h1,h2,h3,h4')].find(
          node => (node.textContent ?? '').replace(/\s+/g, ' ').trim() === name
        );
        if (!(el instanceof HTMLElement) || el.getClientRects().length === 0) return null;
        return el.getBoundingClientRect().y;
      };
      const summary = box('stake-summary-card');
      const positions = heading('Active positions');
      const activity = heading('My activity');
      const manage = document.querySelector('[data-testid="stake-summary-manage-cta"]');
      const manageShown = manage instanceof HTMLElement && manage.getClientRects().length > 0;
      const ready =
        summary !== null &&
        positions !== null &&
        activity !== null &&
        summary < positions &&
        positions < activity &&
        !manageShown;
      return {
        ready,
        detail: `summary=${summary} positions=${positions} activity=${activity} manage=${manageShown}`
      };
    });
  }

  private async detailsCount() {
    return browser.execute(() => {
      const rows = [...document.querySelectorAll('[data-testid^="stake-position-row-"]')];
      return rows.filter(row => {
        const button = [...row.querySelectorAll('button')].find(
          el => (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Details'
        );
        return button instanceof HTMLElement && button.getClientRects().length > 0;
      }).length;
    });
  }

  private async governanceBox() {
    return browser.execute(() => {
      const root = document.querySelector('[data-testid="stake-overview-links"]');
      const link = [...(root?.querySelectorAll('a') ?? [])].find(el =>
        (el.textContent ?? '').includes('Governance')
      );
      if (!(link instanceof HTMLElement) || link.getClientRects().length === 0) return null;
      const rect = link.getBoundingClientRect();
      return { width: rect.width, innerWidth: window.innerWidth };
    });
  }

  private async box(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (!(el instanceof HTMLElement) || el.getClientRects().length === 0) return null;
      const rect = el.getBoundingClientRect();
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        fontSize: getComputedStyle(el).fontSize,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight
      };
    }, testId);
  }

  private async shown(testId: string) {
    return browser.execute((id: string) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el instanceof HTMLElement && el.getClientRects().length > 0;
    }, testId);
  }

  private async waitEnabled(testId: string, timeout: number) {
    await browser.waitUntil(
      () =>
        browser.execute((id: string) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          return el instanceof HTMLInputElement && !el.disabled;
        }, testId),
      { timeout, interval: 200, timeoutMsg: `${testId} stayed disabled` }
    );
  }

  private async waitFor(testId: string, timeout: number, message: string) {
    await browser.waitUntil(async () => this.present(testId), {
      timeout,
      interval: 200,
      timeoutMsg: message
    });
  }

  private async present(testId: string) {
    return browser.execute(
      (id: string) => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement,
      testId
    );
  }

  private async where() {
    return browser.execute(() => {
      const ids = [
        'stake-manage-takeover',
        'stake-position-details',
        'stake-takeover',
        'stake-postmortem-modal'
      ].filter(id => document.querySelector(`[data-testid="${id}"]`) instanceof HTMLElement);
      return `${window.location.pathname}${window.location.search} nodes=${ids.join(',') || 'none'}`;
    });
  }

  private async chipText() {
    return browser.execute(() => {
      const el = document.querySelector('[data-testid="wallet-chip"]');
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    });
  }
}
