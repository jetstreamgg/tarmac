import { browser } from '@wdio/globals';
import { createPublicClient, erc20Abi, getAddress, http, isAddress, type Address } from 'viem';
import { mcdDaiAddress, mkrAddress, skyAddress, usdsAddress } from '@/hooks';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { NetworkName } from '../../e2e/utils/constants';
import { getRpcUrlFromFile } from '../../e2e/utils/getRpcUrlFromFile';
import { APPIUM_TEST_ACCOUNT_KEY } from '../../e2e/utils/testWallets';
import { visit } from '../visit';

// The pool account's mainnet funding. The same case as the Playwright suite, on
// the device. SKY is only logged: its balance is funded far above the others.

const TOKENS = [
  ['USDS', usdsAddress[TENDERLY_CHAIN_ID]],
  ['DAI', mcdDaiAddress[TENDERLY_CHAIN_ID]],
  ['MKR', mkrAddress[TENDERLY_CHAIN_ID]],
  ['SKY', skyAddress[TENDERLY_CHAIN_ID]]
] as const;

const sanitize = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
};

const claimedAccount = async (): Promise<Address> => {
  const account = await browser.execute(
    (key: string) => sessionStorage.getItem(key),
    APPIUM_TEST_ACCOUNT_KEY
  );
  if (!account || !isAddress(account)) throw new Error('No claimed account');
  return getAddress(account);
};

describe('Verify funding', () => {
  it('Verify account is funded correctly', async () => {
    const account = await claimedAccount();
    console.log(`Verifying funding for account: ${account}`);

    const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
    await visit(base);
    await browser.waitUntil(
      async () => browser.execute(() => document.querySelector('#root') instanceof HTMLElement),
      { timeout: 30_000, timeoutMsg: 'App root did not appear' }
    );

    const client = createPublicClient({
      transport: http(await getRpcUrlFromFile(NetworkName.mainnet).catch(sanitize))
    });

    for (const [token, tokenAddress] of TOKENS) {
      let balance: bigint;
      try {
        balance = await client.readContract({
          address: getAddress(tokenAddress),
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [account]
        });
      } catch (error) {
        sanitize(error);
      }
      const nonZero = balance > 0n;
      console.log(`${token}: ${balance} (non-zero: ${nonZero})`);
      if (token !== 'SKY' && !nonZero) throw new Error(`${token} balance was 0`);
    }

    const buttonVisible = await browser.execute(() =>
      [...document.querySelectorAll('button')].some(el => /mock wallet/i.test(el.textContent ?? ''))
    );
    console.log(`Mock wallet button visible: ${buttonVisible}`);
  });
});
