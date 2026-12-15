import { runPsmConversionTests } from './psm-conversion';

// Arbitrum PSM 1:1 conversion. The same cases as the Playwright suite, on the device.
// The URL deep link is mainnet-only, so it is not here.

describe('Arbitrum PSM 1:1 Conversion tests', () => {
  runPsmConversionTests('Tenderly Arbitrum');
});
