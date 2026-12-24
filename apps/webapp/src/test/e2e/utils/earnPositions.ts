import type { Page } from '@playwright/test';
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  http,
  numberToHex,
  parseAbi,
  parseUnits,
  type Address
} from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { stUsdsAddress, usdcAddress, usdsAddress } from '@/hooks/generated';
import { PENDLE_MARKETS } from '@/hooks/pendle/constants';
import { NetworkName } from './constants';
import { stubForkCalls } from './forkCallStub';
import { getRpcUrlFromFile } from './getRpcUrlFromFile';
import { PT_SUSDS_PT_TOKEN } from './pendleE2e';
import { SPK_REWARD_CONTRACT } from './rewardsE2e';
import { same } from './rpcShim';
import { USDC_RISK_CAPITAL_VAULT } from './vaultsE2e';

/**
 * Earn positions staged on-chain, for specs where the app won't take a supply.
 * The pool accounts already hold sUSDS on every network, which is a savings
 * position.
 */

const USDS = usdsAddress[TENDERLY_CHAIN_ID];
const USDC = usdcAddress[TENDERLY_CHAIN_ID];
export const STUSDS = stUsdsAddress[TENDERLY_CHAIN_ID];

const abi = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function stake(uint256 amount)',
  'function deposit(uint256 assets, address receiver) returns (uint256 shares)'
]);

/** Sends as `from`, which a vnet allows without its key, and waits for success. */
async function sendAs(
  from: Address,
  to: Address,
  functionName: 'approve' | 'stake' | 'deposit',
  args: unknown[]
) {
  const transport = http(await getRpcUrlFromFile(NetworkName.mainnet));
  const wallet = createWalletClient({ account: from, transport });
  const hash = await wallet.writeContract({ address: to, abi, functionName, args, chain: null } as never);
  const receipt = await createPublicClient({ transport }).waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${functionName} on ${to} reverted (${hash})`);
}

export async function seedRewardsPosition(account: Address, usds: string) {
  const amount = parseUnits(usds, 18);
  await sendAs(account, USDS, 'approve', [SPK_REWARD_CONTRACT, amount]);
  await sendAs(account, SPK_REWARD_CONTRACT, 'stake', [amount]);
}

export async function seedVaultPosition(account: Address, usdc: string) {
  const amount = parseUnits(usdc, 6);
  await sendAs(account, USDC, 'approve', [USDC_RISK_CAPITAL_VAULT, amount]);
  await sendAs(account, USDC_RISK_CAPITAL_VAULT, 'deposit', [amount, account]);
}

export async function seedStUsdsPosition(account: Address, usds: string) {
  const amount = parseUnits(usds, 18);
  await sendAs(account, USDS, 'approve', [STUSDS, amount]);
  await sendAs(account, STUSDS, 'deposit', [amount, account]);
}

/** `token` is anything with a `balanceOf`: a farm or a vault answers with the position. */
export async function balanceOnFork(token: Address, account: Address): Promise<bigint> {
  const transport = http(await getRpcUrlFromFile(NetworkName.mainnet));
  return createPublicClient({ transport }).readContract({
    address: token,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [account]
  });
}

/**
 * Connects this page as a wallet that has never held anything. Call before the
 * first navigation: the script runs after the fixture's, so its account wins.
 */
export async function asEmptyWallet(page: Page) {
  await page.addInitScript(account => {
    (window as unknown as { __TEST_ACCOUNT__: string }).__TEST_ACCOUNT__ = account;
  }, privateKeyToAddress(generatePrivateKey()));
  await readUndeployedPtAsEmpty(page);
}

/**
 * The fork's parent predates the live Fixed Yield market, so that market's
 * balance can't be read there, and the app won't tell a wallet it holds nothing
 * while a balance is unread. Answers the read with zero, for this page only.
 */
async function readUndeployedPtAsEmpty(page: Page) {
  const undeployed = PENDLE_MARKETS.map(market => market.ptToken).filter(
    token => !same(token, PT_SUSDS_PT_TOKEN)
  );
  const balanceOf = encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [USDS] }).slice(
    0,
    10
  );
  await stubForkCalls(page, NetworkName.mainnet, (target, data) =>
    data.startsWith(balanceOf) && undeployed.some(token => same(target, token))
      ? numberToHex(0, { size: 32 })
      : undefined
  );
}
