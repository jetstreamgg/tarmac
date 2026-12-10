import { NetworkSwitchPage } from '../pages/NetworkSwitchPage';

// Network switching on navigation. The same cases as the Playwright suite, on
// the device. A dropped DevTools connection reloads the open URL, so the step
// that got there — connect on Base, then the navigation — runs again.

const AUTO_SWITCH_COPY = (widget: string) =>
  `To access ${widget}, you need to be on mainnet. We've switched your network automatically.`;
const GENERIC_COPY = 'The network has changed';

describe('Network switching on navigation (V2 shell)', () => {
  it('TopNav Stake from Base switches to the fork and explains why', async () => {
    const page = new NetworkSwitchPage();
    await page.fromBase(async () => {
      await page.clickNav('stake');
    });
    await page.expectState({
      url: /\/stake/,
      chain: 'Tenderly Mainnet',
      present: [AUTO_SWITCH_COPY('Stake'), 'Tenderly Base', 'Tenderly Mainnet'],
      testId: 'stake-network'
    });
  });

  it('Earn marketplace renders on Base; a Fixed row switches on landing', async () => {
    const page = new NetworkSwitchPage();
    try {
      await page.fromBase(async () => {
        await page.freezeFixedMarketClock();
        await page.clickNav('earn');
      });
      await page.expectState({
        url: /\/earn(?:\?|$)/,
        chain: 'Tenderly Base',
        testId: 'earn-opportunities-table'
      });
      await page.and(async () => {
        await page.openEarnCard('fixed-');
      });
      await page.expectState({
        url: /\/earn\/fixed\/[a-z0-9-]+/,
        chain: 'Tenderly Mainnet',
        present: [AUTO_SWITCH_COPY('Fixed Yield')],
        testId: 'product-detail-network'
      });
    } finally {
      await page.clearFixedMarketClock();
    }
  });

  it('Earn stUSDS row from Base switches to the fork', async () => {
    const page = new NetworkSwitchPage();
    await page.fromBase(async () => {
      await page.clickNav('earn');
      await page.openEarnCard('stusds');
    });
    await page.expectState({
      url: /\/earn\/stusds/,
      chain: 'Tenderly Mainnet',
      present: [AUTO_SWITCH_COPY('stUSDS')],
      testId: 'product-detail-network'
    });
  });

  it('Savings from Base stays on Base with no switch and no toast', async () => {
    const page = new NetworkSwitchPage();
    await page.fromBase(async () => {
      await page.clickNav('earn');
      await page.openEarnCard('savings');
    });
    await page.expectState({
      url: /\/earn\/savings/,
      chain: 'Tenderly Base',
      absent: ['To access', GENERIC_COPY],
      testId: 'product-detail-network'
    });
  });

  it('Stake on Tenderly Mainnet renders directly with no switch and no toast', async () => {
    const page = new NetworkSwitchPage();
    await page.open(`/portfolio?geo_module_stake=true`);
    await page.connectOnPortfolio();
    await page.and(async () => {
      await page.clickNav('stake');
    });
    await page.expectState({
      url: /\/stake/,
      chain: 'Tenderly Mainnet',
      absent: ['To access', GENERIC_COPY],
      testId: 'stake-network'
    });
  });

  it('rejected switch falls back to Portfolio; retrying the module prompts again', async () => {
    const page = new NetworkSwitchPage();
    await page.fromBase(async () => {
      await page.armSwitchError('reject');
      await page.clickNav('stake');
    });
    await page.expectState({
      url: /\/portfolio/,
      chain: 'Tenderly Base',
      absent: ['To access']
    });
    await page.and(async () => {
      await page.clickNav('stake');
    });
    await page.expectState({
      url: /\/stake/,
      chain: 'Tenderly Mainnet',
      present: [AUTO_SWITCH_COPY('Stake')]
    });
  });

  it('wallet switch error falls back to Portfolio identically', async () => {
    const page = new NetworkSwitchPage();
    await page.fromBase(async () => {
      await page.armSwitchError('error');
      await page.clickNav('stake');
    });
    await page.expectState({
      url: /\/portfolio/,
      chain: 'Tenderly Base',
      absent: ['To access']
    });
  });

  it('manual switch to Base while on Stake redirects to Portfolio', async () => {
    const page = new NetworkSwitchPage();
    await page.open('/portfolio');
    await page.connectOnPortfolio();
    await page.and(async () => {
      await page.clickNav('stake');
    });
    await page.expectState({ url: /\/stake/, testId: 'stake-network' });
    await page.and(async () => {
      await page.switchWallet('Tenderly Base');
    });
    await page.expectState({
      url: /\/portfolio/,
      chain: 'Tenderly Base',
      present: [GENERIC_COPY],
      absent: ['To access']
    });
  });

  it('wallet-side switch to Base while on Savings stays put and is announced', async () => {
    const page = new NetworkSwitchPage();
    await page.open(`/portfolio?geo_module_savings=true`);
    await page.connectOnPortfolio();
    await page.and(async () => {
      await page.clickNav('earn');
      await page.openEarnCard('savings');
    });
    await page.expectState({ url: /\/earn\/savings/, testId: 'product-detail-network' });
    await page.and(async () => {
      await page.switchWallet('Tenderly Base');
    });
    await page.expectState({
      url: /\/earn\/savings/,
      chain: 'Tenderly Base',
      present: [GENERIC_COPY]
    });
  });

  it('the Savings network dropdown switches the wallet', async () => {
    const page = new NetworkSwitchPage();
    await page.open(`/portfolio?geo_module_savings=true`);
    await page.connectOnPortfolio();
    await page.and(async () => {
      await page.clickNav('earn');
      await page.openEarnCard('savings');
    });
    await page.expectState({ url: /\/earn\/savings/, testId: 'product-detail-network' });
    await page.and(async () => {
      await page.selectNetwork('Tenderly Base');
    });
    await page.expectState({
      url: /\/earn\/savings/,
      absent: [GENERIC_COPY],
      testId: 'product-detail-network',
      testIdText: 'Tenderly Base'
    });
  });

  it('the Stake network pill is static — one supported chain', async () => {
    const page = new NetworkSwitchPage();
    await page.open('/portfolio');
    await page.connectOnPortfolio();
    await page.and(async () => {
      await page.clickNav('stake');
    });
    await page.expectState({ url: /\/stake/, testId: 'stake-network' });
    await page.clickTestId('stake-network');
    await page.expectNoListbox();
  });

  it('a deep link at an unusable network param is spent and overruled', async () => {
    const page = new NetworkSwitchPage();
    await page.open('/stake?network=tenderlybase');
    await page.expectState({
      url: /\/stake(?!.*network=)/,
      chain: 'Tenderly Mainnet',
      absent: ['To access'],
      testId: 'stake-network'
    });
  });

  it('a garbage network param is stripped and Stake still renders', async () => {
    const page = new NetworkSwitchPage();
    await page.open('/stake?network=foobar');
    await page.expectState({
      url: /\/stake(?!.*network=)/,
      testId: 'stake-network'
    });
  });

  describe('a wallet that never answers the switch', () => {
    const parkOnPolygon = async (page: NetworkSwitchPage) => {
      await page.fromBase(async () => {
        await page.parkUnanswered();
        await page.clickNav('earn');
      });
      await page.expectState({ url: /\/earn(?:\?|$)/, testId: 'earn-opportunities-table' });
    };

    it('reward pages still render, after a stalled Savings visit and straight from Earn', async () => {
      const page = new NetworkSwitchPage();
      await parkOnPolygon(page);
      await page.and(async () => {
        await page.openEarnCard('savings');
      });
      await page.expectState({ url: /\/earn\/savings/, testId: 'product-detail-network' });
      await page.and(async () => {
        await page.clickNav('earn');
        await page.openEarnCard('rewards-spk');
      });
      await page.expectState({ url: /\/earn\/rewards\/0x/i });
      await page.expectRewardsShell();
      await page.and(async () => {
        await page.clickNav('earn');
        await page.openEarnCard('rewards-grove');
      });
      await page.expectState({ url: /\/earn\/rewards\/0x/i });
      await page.expectRewardsShell();
    });

    it("the modal's switch button stays live, and works once the wallet recovers", async () => {
      const page = new NetworkSwitchPage();
      await parkOnPolygon(page);
      await page.and(async () => {
        await page.openEarnCard('savings');
      });
      await page.expectState({ url: /\/earn\/savings/, testId: 'product-detail-network' });
      await page.and(async () => {
        await page.clickSupply();
      });
      await page.expectChainGuardSwitchEnabled();
      await page.releaseSwitchHang();
      await page.clickChainGuardSwitch();
      await page.expectChainGuardGone();
    });
  });
});
