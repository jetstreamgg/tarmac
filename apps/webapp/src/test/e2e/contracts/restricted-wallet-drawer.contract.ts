import { SKY_APP_UI_FILE, type TestContract } from './types';

/** Wallet drawer groups in a restricted region (Shell QA §2 C-7, C-8). */
export const restrictedWalletDrawerContract: TestContract = {
  id: 'restricted-wallet-drawer',
  qaCase: 'Shell C-7 / C-8',
  figma: {
    fileKey: SKY_APP_UI_FILE,
    frames: ['5068:96171', '5068:96331', '5068:97160']
  },
  intent: 'The drawer splits the assets into what the region can put to work and what it cannot',
  preconditions: ['restricted region', 'connected wallet', 'drawer open'],
  steps: [
    { action: 'SKY stays available', locator: { testId: 'wallet-drawer-available' } },
    { action: 'stablecoins are not', locator: { testId: 'wallet-drawer-unavailable' } },
    { action: 'note', locator: { testId: 'earn-access-note' } }
  ],
  oracle: 'badge reads withdraw only for a holder and view only for anyone else; only SKY has a CTA'
};
