import { SKY_APP_UI_FILE, type TestContract } from './types';

/** Early withdrawal modal — form, review, confirm (Pendle QA §2 B-5). */
export const pendleWithdrawFlowContract: TestContract = {
  id: 'pendle-withdraw-flow',
  qaCase: 'B-5',
  figma: {
    fileKey: SKY_APP_UI_FILE,
    frames: ['2193:73598', '2193:73807']
  },
  intent: 'User sells PT before maturity at the market price',
  preconditions: ['connected wallet holding PT', 'market not matured on-chain', 'on /earn/fixed/:slug'],
  steps: [
    { action: 'open withdraw modal', locator: { testId: 'pendle-position-withdraw' } },
    { action: 'enter amount', locator: { testId: 'pendle-modal-amount-input' } },
    { action: 'review', locator: { role: { type: 'button', name: 'Review' } } },
    { action: 'confirm', locator: { role: { type: 'button', name: 'Confirm' } } }
  ],
  oracle: 'PT balance decreases and USDS balance increases on-chain'
};
