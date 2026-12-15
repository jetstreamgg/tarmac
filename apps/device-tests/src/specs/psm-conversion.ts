import { browser } from '@wdio/globals';
import { ConvertPage } from '../pages/ConvertPage';
import { setSendRules } from '../pageRpc';

// Shared PSM 1:1 cases. The source_token deep link is mainnet-only, so it lives on that spec.

export function runPsmConversionTests(
  chainName:
    'Tenderly Base' | 'Tenderly Arbitrum' | 'Tenderly Optimism' | 'Tenderly Unichain' | 'Tenderly Mainnet'
) {
  // A rejected send must not stay armed for the next case.
  afterEach(async () => {
    try {
      await setSendRules([]);
    } catch {
      // The session is already gone, so there is nothing left to clear.
    }
  });

  describe('PSM Conversion — Navigation & UI', () => {
    it('The /convert destination shows the swap surface', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      const heading = await convert.heading();
      if (heading !== 'Convert stablecoins') throw new Error(`Heading was "${heading}"`);
      if (!(await convert.present('convert-card'))) throw new Error('The convert card is missing');
      if (!(await convert.present('convert-network'))) throw new Error('The network row is missing');
    });

    it('Review is disabled when no amount is entered', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      if ((await convert.text('convert-review-cta')) !== 'Review')
        throw new Error('Review did not read Review');
      if (!(await convert.controlDisabled('convert-review-cta'))) throw new Error('Review was enabled');
    });

    it('Shows from and to inputs with the default USDC → USDS direction', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      if (!(await convert.text('convert-from-token')).includes('USDC'))
        throw new Error('From token was not USDC');
      if (!(await convert.text('convert-to-token')).includes('USDS'))
        throw new Error('To token was not USDS');
      const from = await browser.execute(
        () => document.querySelector('[data-testid="convert-from-amount"]') instanceof HTMLInputElement
      );
      if (!from) throw new Error('The from amount is not editable');
      if ((await convert.tag('convert-to-amount')) === 'INPUT') throw new Error('The to amount is an input');
    });

    it('Shows wallet balances when connected', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      if (!/Balance: [\d,.]+/.test(await convert.text('convert-from-balance')))
        throw new Error('From balance did not show a number');
      if (!/Balance: [\d,.]+/.test(await convert.text('convert-to-balance')))
        throw new Error('To balance did not show a number');
    });
  });

  describe('PSM Conversion — Amount entry', () => {
    it('Entering an amount enables the Review button', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('10');
      await browser.waitUntil(async () => !(await convert.controlDisabled('convert-review-cta')), {
        timeout: 30_000,
        timeoutMsg: 'Review stayed disabled'
      });
    });

    it('Target amount mirrors origin amount 1:1', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('225');
      let target = '';
      await browser
        .waitUntil(
          async () => {
            target = await convert.text('convert-to-amount');
            return target === '225.00';
          },
          { timeout: 15_000, interval: 200 }
        )
        .catch(() => {
          throw new Error(`Target amount was "${target}"`);
        });
    });

    it('Percentage buttons set correct amounts', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.click('convert-from-percent-100');
      const origin = parseFloat((await convert.fieldValue('convert-from-amount')).replace(/,/g, ''));
      if (!(origin > 0)) throw new Error(`Percent fill was "${origin}"`);
      if (!/[1-9]/.test(await convert.text('convert-to-amount'))) throw new Error('Target stayed empty');
    });

    it('Shows "Insufficient funds" when amount exceeds balance', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('999999999');
      let error = '';
      await browser
        .waitUntil(
          async () => {
            error = await convert.text('convert-error');
            return error === 'Insufficient funds';
          },
          { timeout: 15_000, interval: 200 }
        )
        .catch(() => {
          throw new Error(`Error was "${error}"`);
        });
      if (!(await convert.controlDisabled('convert-review-cta'))) throw new Error('Review stayed enabled');
    });

    it('Clearing the amount disables Review again', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('100');
      await browser.waitUntil(async () => !(await convert.controlDisabled('convert-review-cta')), {
        timeout: 30_000,
        timeoutMsg: 'Review stayed disabled'
      });
      await convert.fillFromAmount('');
      await browser.waitUntil(async () => convert.controlDisabled('convert-review-cta'), {
        timeout: 15_000,
        timeoutMsg: 'Review stayed enabled after the amount was cleared'
      });
    });
  });

  describe('PSM Conversion — Direction switching', () => {
    it('Flip changes USDC→USDS to USDS→USDC', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      if (!(await convert.text('convert-from-token')).includes('USDC'))
        throw new Error('From token was not USDC');
      if (!(await convert.text('convert-to-token')).includes('USDS'))
        throw new Error('To token was not USDS');
      await convert.click('convert-flip');
      if (!(await convert.text('convert-from-token')).includes('USDS'))
        throw new Error('Flip did not move USDS');
      if (!(await convert.text('convert-to-token')).includes('USDC'))
        throw new Error('Flip did not move USDC');
    });

    it('Flip preserves the typed amount', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('50');
      let target = '';
      await browser
        .waitUntil(async () => {
          target = await convert.text('convert-to-amount');
          return target === '50.00';
        })
        .catch(() => {
          throw new Error(`Target amount was "${target}"`);
        });
      await convert.click('convert-flip');
      const value = await convert.fieldValue('convert-from-amount');
      if (value !== '50') throw new Error(`Amount after flip was "${value}"`);
    });

    it('Double flip returns to the original direction', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      if (!(await convert.text('convert-from-token')).includes('USDC'))
        throw new Error('From token was not USDC');
      await convert.click('convert-flip');
      if (!(await convert.text('convert-from-token')).includes('USDS'))
        throw new Error('First flip did not move USDS');
      await convert.click('convert-flip');
      if (!(await convert.text('convert-from-token')).includes('USDC'))
        throw new Error('Second flip did not return to USDC');
    });
  });

  describe('PSM Conversion — Review modal', () => {
    it('Review modal shows the conversion breakdown', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('225');
      await convert.review();
      const dialog = await browser.execute(() =>
        [...document.querySelectorAll('[role="dialog"]')].map(el => el.textContent ?? '').join('\n')
      );
      if (!dialog.includes('Review conversion')) throw new Error('Review conversion did not open');
      if ((await convert.text('convert-modal-from-amount')) !== '225.00')
        throw new Error('The review from amount was not 225.00');
      if ((await convert.text('convert-modal-to-amount')) !== '225.00')
        throw new Error('The review to amount was not 225.00');
      if (!dialog.includes('$0.00')) throw new Error('The review did not show a zero fee');
    });

    it('Review modal shows the breakdown for the flipped direction', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.click('convert-flip');
      await convert.fillFromAmount('100');
      await convert.review();
      const from = await convert.text('convert-modal-from-amount');
      if (from !== '100.00') throw new Error(`The review from amount was "${from}"`);
    });

    it('Closing the review modal returns to the editable form', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('100');
      await convert.review();
      await convert.click('transaction-modal-close');
      const value = await convert.fieldValue('convert-from-amount');
      if (value !== '100') throw new Error(`Amount after close was "${value}"`);
      if (await convert.controlDisabled('convert-review-cta')) throw new Error('Review stayed disabled');
    });
  });

  describe('PSM Conversion — Bundled transaction', () => {
    it('USDC to USDS bundled conversion completes successfully', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('5');
      await convert.reviewAndConfirm();
      await convert.expectSuccess('USDC converted to USDS!');
      let value = await convert.fieldValue('convert-from-amount');
      await browser
        .waitUntil(async () => {
          value = await convert.fieldValue('convert-from-amount');
          return value === '' && (await convert.controlDisabled('convert-review-cta'));
        })
        .catch(() => {
          throw new Error(`The form did not reset. Amount was "${value}"`);
        });
    });

    it('USDS to USDC bundled conversion completes successfully', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.click('convert-flip');
      await convert.fillFromAmount('5');
      await convert.reviewAndConfirm();
      await convert.expectSuccess('USDS converted to USDC!');
    });

    it('Transaction screen shows the approve and convert steps', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('5');
      await convert.reviewAndConfirm();
      await convert.expectApproveAndConvertSteps();
      await convert.expectSuccess();
    });
  });

  describe('PSM Conversion — Sequential transaction', () => {
    it('Conversion with bundling toggled off completes in two steps', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('5');
      await convert.review();
      await convert.confirm();
      await convert.expectApproveAndConvertSteps();
      await convert.expectSuccess();
    });
  });

  describe('PSM Conversion — Error handling', () => {
    it('A send that never reaches the network shows the error state with Back and Retry', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('5');
      await convert.review();
      await browser.waitUntil(
        () =>
          browser.execute(() =>
            [...document.querySelectorAll('button')].some(el => {
              if (!(el instanceof HTMLButtonElement) || el.disabled) return false;
              return (el.textContent ?? '').replace(/\s+/g, ' ').trim() === 'Confirm';
            })
          ),
        { timeout: 60_000, timeoutMsg: 'Confirm stayed disabled' }
      );
      await setSendRules([{ action: 'abort' }]);
      await convert.confirm();
      // The wallet never reported the send, so the chip says "Not confirmed", not "Transaction failed" (APP-722).
      let badge = '';
      await browser
        .waitUntil(
          async () => {
            badge = await convert.text('transaction-status-badge');
            return /Not confirmed/.test(badge);
          },
          { timeout: 60_000, interval: 500 }
        )
        .catch(() => {
          throw new Error(`Status was "${badge}"`);
        });
      if (
        !(await browser.execute(() =>
          [...document.querySelectorAll('button')].some(el => (el.textContent ?? '').includes('Try again'))
        ))
      )
        throw new Error('Try again was not offered');
      await convert.clickLastButton('Back');
      if (!(await convert.present('convert-modal-review'))) throw new Error('Back did not return to review');
      await setSendRules([]);
    });
  });

  describe('PSM Conversion — Round-trip', () => {
    it('Convert USDC to USDS, then USDS back to USDC', async () => {
      const convert = new ConvertPage();
      await convert.gotoConnected(chainName);
      await convert.fillFromAmount('3');
      await convert.reviewAndConfirm();
      await convert.expectSuccess('USDC converted to USDS!');
      await convert.click('convert-flip');
      await convert.fillFromAmount('3');
      await convert.reviewAndConfirm();
      await convert.expectSuccess('USDS converted to USDC!');
    });
  });
}
