import { browser } from '@wdio/globals';
import { encodeFunctionData, erc20Abi, numberToHex, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { PENDLE_MARKETS } from '@/hooks/pendle/constants';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { NetworkName } from '@/test/e2e/utils/constants';
import { PT_SUSDS_PT_TOKEN } from '@/test/e2e/utils/pendleE2e';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { setForkCallStubs } from './pageRpc';
import { visit } from './visit';

let emptyAccount: Address | undefined;

/**
 * Replaces the claimed pool account with a fresh address that has never held
 * anything. Call after `beforeTest` has claimed, before the first product load.
 */
export async function useEmptyWallet() {
  const account = privateKeyToAddress(generatePrivateKey());
  emptyAccount = account;
  await browser.execute(
    (key: string, value: string) => {
      sessionStorage.setItem(key, value);
      (window as unknown as { __TEST_ACCOUNT__: string }).__TEST_ACCOUNT__ = value;
    },
    APPIUM_TEST_ACCOUNT_KEY,
    account
  );
  const base = browser.options.baseUrl ?? 'http://127.0.0.1:3000';
  await installEmptyWalletPtStubs();
  await visit(base);
  await installEmptyWalletPtStubs();
  return account;
}

/**
 * The fork cannot read the live PT market, and the app will not call a wallet
 * empty while that balance is unread. Answer those reads with zero.
 * `resetRpcShim` drops the answers, so call this again after a reset.
 */
export async function installEmptyWalletPtStubs() {
  if (!emptyAccount) return;
  const undeployed = PENDLE_MARKETS.map(market => market.ptToken).filter(
    token => token.toLowerCase() !== PT_SUSDS_PT_TOKEN.toLowerCase()
  );
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [emptyAccount]
  });
  const zero = numberToHex(0, { size: 32 });
  await setForkCallStubs(
    await getRpcUrlFromFile(NetworkName.mainnet),
    undeployed.map(to => ({ to, data, result: zero }))
  );
}
