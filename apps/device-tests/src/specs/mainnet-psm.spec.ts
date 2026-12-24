import { ConvertPage } from '../pages/ConvertPage';
import { runPsmConversionTests } from './psm-conversion';

// Mainnet PSM 1:1 conversion. The same cases as the Playwright suite, on the device.
// A dropped DevTools connection reloads the convert URL the case was on, including
// source_token, then the command runs again.

describe('Mainnet PSM 1:1 Conversion tests', () => {
  runPsmConversionTests('Tenderly Mainnet');

  describe('PSM Conversion — URL state', () => {
    it('source_token=USDS starts in the USDS→USDC direction', async () => {
      const convert = new ConvertPage();
      await convert.open('source_token=USDS');
      await convert.connect();
      await convert.switchChain('Tenderly Mainnet');
      if (!(await convert.text('convert-from-token')).includes('USDS'))
        throw new Error('From token was not USDS');
      if (!(await convert.text('convert-to-token')).includes('USDC'))
        throw new Error('To token was not USDC');
    });
  });
});
