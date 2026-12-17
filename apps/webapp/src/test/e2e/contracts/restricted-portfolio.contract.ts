import { SKY_APP_UI_FILE, type TestContract } from './types';

/**
 * Portfolio in a restricted region (Portfolio QA §2 A-13, A-14). The banner's copy
 * differs from these Figma frames on purpose (APP-741).
 */
export const restrictedPortfolioContract: TestContract = {
  id: 'restricted-portfolio',
  qaCase: 'Portfolio A-13 / A-14',
  figma: {
    fileKey: SKY_APP_UI_FILE,
    frames: ['5220:79957', '5220:81838']
  },
  intent: 'A restricted user sees what their wallet can still do, and withdraws from a position card',
  preconditions: ['restricted region', 'connected wallet', 'on /portfolio'],
  steps: [
    { action: 'holder', locator: { testId: 'portfolio-withdraw-only-banner' } },
    { action: 'no position', locator: { testId: 'portfolio-view-only-banner' } },
    { action: 'withdraw from a card', locator: { testId: 'position-card-withdraw' } }
  ],
  oracle: 'one banner, matching the wallet; cards offer Withdraw alone; the withdrawal confirms on-chain'
};
