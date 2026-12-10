import { runPsmConversionTests } from './psm-conversion';

// Unichain PSM 1:1 conversion. The same cases as the Playwright suite, on the device.
// The URL deep link is mainnet-only, so it is not here. A dropped DevTools
// connection reloads the open URL, and ConvertPage opens /convert again.

describe('Unichain PSM 1:1 Conversion tests', () => {
  runPsmConversionTests('Tenderly Unichain');
});
