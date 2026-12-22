import { SKY_APP_UI_FILE, type TestContract } from './types';

/** Limited access modal, once per browser (Shell QA §2 C-10). */
export const restrictedLimitedAccessContract: TestContract = {
  id: 'restricted-limited-access',
  qaCase: 'Shell C-10',
  figma: {
    fileKey: SKY_APP_UI_FILE,
    frames: ['5068:95492']
  },
  intent: 'A visitor from a restricted region is told once what they can and cannot do',
  preconditions: ['restricted region', 'modal never dismissed in this browser'],
  steps: [
    { action: 'modal opens on page load', locator: { testId: 'limited-access-modal' } },
    { action: 'dismiss', locator: { testId: 'limited-access-modal-close' } },
    { action: 'reopen from a Learn more', locator: { testId: 'restriction-learn-more' } }
  ],
  oracle:
    'modal closes, and stays away on the next page, on connecting a wallet and on reload; a Learn more reopens it without "I understand"'
};
