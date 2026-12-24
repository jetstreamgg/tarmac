import { SKY_APP_UI_FILE, type TestContract } from './types';

/** Product pages where the region takes no new supply (product modules' QA §2, APP-735). */
export const restrictedProductContract: TestContract = {
  id: 'restricted-product',
  qaCase: 'Earn A-8 / Savings E-1',
  figma: {
    fileKey: SKY_APP_UI_FILE,
    frames: ['5068:95457']
  },
  intent: 'A restricted user can read every Earn product and leave a position, but not supply',
  preconditions: ['restricted region', 'on an Earn product page'],
  steps: [
    { action: 'without a wallet', locator: { testId: 'restriction-connect-wallet' } },
    { action: 'connected, without a position', locator: { testId: 'view-only-badge' } },
    { action: 'availability replaces the rate', locator: { testId: 'product-availability' } },
    { action: 'Learn more replaces Supply', locator: { testId: 'restriction-learn-more' } },
    { action: 'Learn more opens the limited access modal', locator: { testId: 'limited-access-modal' } },
    { action: 'with a position', locator: { testId: 'withdraw-only-badge' } },
    { action: 'note under Withdraw', locator: { testId: 'withdraw-only-note' } }
  ],
  oracle:
    'no supply control in any state, and connecting queues none; a withdrawal confirms and lowers the position on-chain'
};
