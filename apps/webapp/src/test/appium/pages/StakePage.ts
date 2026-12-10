import { $, browser } from '@wdio/globals';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { URL_SKY_INDEXER } from '@/hooks/constants';
import { STAKE_INDEXER_KEY, type StakeIndexerAnswers } from '../../e2e/utils/browserRpcShim';
import { SKY_FARM, SPK_FARM, USDS_FARM } from '../../e2e/utils/stakeOnChain';
import { resetRpcShim } from '../pageRpc';
import { visit } from '../visit';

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

/** Chrome or Safari on a phone, for /stake. Selectors stay here. */
export class StakePage {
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
