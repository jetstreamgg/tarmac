import {
  createPublicClient,
  encodeAbiParameters,
  erc20Abi,
  http,
  keccak256,
  numberToHex,
  parseAbi,
  parseUnits,
  zeroAddress,
  type Address
} from 'viem';
import { mainnet } from 'viem/chains';
import type { Page } from '@playwright/test';
import {
  PENDLE_API_BASE_URL,
  PENDLE_EMPTY_LIMIT,
  PENDLE_EMPTY_SWAP_DATA,
  PENDLE_ROUTER_V4_ABI,
  PENDLE_ROUTER_V4_ADDRESS
} from '@/hooks/pendle/constants';
import type { PendleConvertRequest, PendleConvertResponseRaw } from '@/hooks/pendle/pendle';
import { NetworkName } from './constants';
import { getRpcUrlFromFile } from './getRpcUrlFromFile';
import {
  PT_SUSDS_EXPIRY_SEC,
  PT_SUSDS_MARKET_ADDRESS,
  PT_SUSDS_PT_TOKEN,
  PT_SUSDS_YT_TOKEN
} from './pendleE2e';

/** Raw JSON-RPC for Tenderly cheat methods (same style as stakeOnChain.ts). */
async function cheat(rpcUrl: string, method: string, params: unknown[]): Promise<void> {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  if (!response.ok) throw new Error(`${method} failed: ${response.statusText}`);
  const data = await response.json();
  if (data.error) throw new Error(`${method} RPC error: ${JSON.stringify(data.error)}`);
}

async function rpcUrlFor(network = NetworkName.mainnet): Promise<string> {
  return getRpcUrlFromFile(network);
}

/** Credit PT-sUSDS on the Tenderly fork via storage-slot overwrite. */
export async function cheatMintPtSusds(
  account: Address,
  amount = '100',
  network = NetworkName.mainnet
): Promise<void> {
  const rpcUrl = await rpcUrlFor(network);
  const pub = createPublicClient({ transport: http(rpcUrl) });
  const code = await pub.getCode({ address: PT_SUSDS_PT_TOKEN });
  if (!code || code === '0x') {
    throw new Error(`cheatMintPtSusds: PT-sUSDS not deployed on ${network} fork`);
  }

  const wad = parseUnits(amount, 18);
  const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [account, 0n]));
  await cheat(rpcUrl, 'tenderly_setStorageAt', [PT_SUSDS_PT_TOKEN, slot, numberToHex(wad, { size: 32 })]);
  await cheat(rpcUrl, 'evm_mine', []);

  const balance = await pub.readContract({
    address: PT_SUSDS_PT_TOKEN,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [account]
  });
  if (balance !== wad) {
    throw new Error(`cheatMintPtSusds: expected ${wad}, got ${balance} for ${account}`);
  }
}

/** Warp the shared vnet clock past a Pendle market expiry. */
export async function advanceChainPastPendleExpiry(
  expirySec = PT_SUSDS_EXPIRY_SEC,
  network = NetworkName.mainnet
): Promise<void> {
  const rpcUrl = await rpcUrlFor(network);
  const pub = createPublicClient({ transport: http(rpcUrl) });
  const block = await pub.getBlock();
  const now = Number(block.timestamp);
  if (now <= expirySec) {
    const delta = expirySec - now + 86_400;
    await cheat(rpcUrl, 'evm_increaseTime', [numberToHex(BigInt(delta))]);
    await cheat(rpcUrl, 'evm_mine', []);
  }
}

/** Pendle UI maturity uses `Date.now()` — freeze one day past expiry before goto. */
export async function installPendleUiMaturity(page: Page, expirySec = PT_SUSDS_EXPIRY_SEC): Promise<void> {
  await freezePageDate(page, expirySec + 86_400);
}

/** Freeze the UI clock 30 days before expiry so live-market specs keep passing after the real expiry. */
export async function installPendleUiBeforeMaturity(
  page: Page,
  expirySec = PT_SUSDS_EXPIRY_SEC
): Promise<void> {
  await freezePageDate(page, expirySec - 30 * 86_400);
}

async function freezePageDate(page: Page, atSec: number): Promise<void> {
  // Prefer Date override over page.clock — fake clocks freeze timers and stall
  // React Query / wagmi settlement on Portfolio.
  await page.addInitScript(sec => {
    const frozenMs = sec * 1000;
    const RealDate = Date;
    class FrozenDate extends RealDate {
      constructor(...args: ConstructorParameters<typeof Date> | []) {
        if (args.length === 0) super(frozenMs);
        else super(...(args as ConstructorParameters<typeof Date>));
      }
      static override now() {
        return frozenMs;
      }
    }
    Object.assign(FrozenDate, {
      parse: RealDate.parse,
      UTC: RealDate.UTC
    });
    // Browser init script — FrozenDate only needs now() + construction override.
    (globalThis as any).Date = FrozenDate;
  }, atSec);
}

/** Stage UI clock + chain warp + on-chain PT balance for matured Portfolio e2e. */
export async function stageMaturedPtSusdsPosition(
  page: Page,
  account: Address,
  options?: { ptAmount?: string; expirySec?: number; network?: NetworkName }
): Promise<void> {
  const expirySec = options?.expirySec ?? PT_SUSDS_EXPIRY_SEC;
  const network = options?.network ?? NetworkName.mainnet;
  const ptAmount = options?.ptAmount ?? '100';

  await installPendleUiMaturity(page, expirySec);
  await cheatMintPtSusds(account, ptAmount, network);
  await advanceChainPastPendleExpiry(expirySec, network);
}

const pendleExpiryAbi = parseAbi(['function expiry() view returns (uint256)']);

/**
 * Keeps PT-sUSDS-26NOV2026 unexpired on-chain, whatever the fork's clock says.
 * That clock depends on what ran before: it continues from the snapshot's date
 * after a revert, starts at the real date on a fork that was never reverted, and
 * `advanceChainPastPendleExpiry` moves it past the maturity for every spec. Past
 * the maturity the contracts refuse an early withdrawal. The expiry is an
 * immutable compiled into the market, PT and YT; rewriting it there leaves the
 * shared clock alone. The UI's maturity is separate: pair this with
 * `installPendleUiBeforeMaturity`.
 */
export async function extendPtSusdsExpiry(days = 30): Promise<void> {
  const rpcUrl = await rpcUrlFor();
  const pub = createPublicClient({ transport: http(rpcUrl) });
  const block = await pub.getBlock();
  // The head block can be as old as the fork, until a transaction lands on it.
  const now = Math.max(Number(block.timestamp), Math.floor(Date.now() / 1000));
  const extended = BigInt(now + days * 86_400);
  const word = (seconds: bigint) => numberToHex(seconds, { size: 32 }).slice(2);

  for (const address of [PT_SUSDS_MARKET_ADDRESS, PT_SUSDS_PT_TOKEN, PT_SUSDS_YT_TOKEN] as const) {
    const readExpiry = () => pub.readContract({ address, abi: pendleExpiryAbi, functionName: 'expiry' });
    const code = await pub.getCode({ address });
    if (!code) throw new Error(`extendPtSusdsExpiry: ${address} is not deployed on the fork`);
    await cheat(rpcUrl, 'tenderly_setCode', [
      address,
      code.replaceAll(word(await readExpiry()), word(extended))
    ]);
    if ((await readExpiry()) !== extended) {
      throw new Error(`extendPtSusdsExpiry: ${address} kept its expiry`);
    }
  }
}

/**
 * Answers Pendle's `/convert` for an early withdrawal of PT-sUSDS with a quote
 * taken from the fork's own market: the live API prices mainnet, where this
 * market has matured. Only the quote is stubbed. The app still builds, checks
 * and sends the router call itself.
 */
export async function quotePtSusdsWithdrawalsFromFork(page: Page, account: Address): Promise<void> {
  const pub = createPublicClient({ transport: http(await rpcUrlFor()) });
  const router = PENDLE_ROUTER_V4_ADDRESS[mainnet.id];
  // PendleERC20 keeps its allowances in slot 1.
  const ownerSlot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [account, 1n]));
  const allowanceSlot = keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [router, ownerSlot])
  );

  await page.route(`${PENDLE_API_BASE_URL}/v3/sdk/*/convert`, async route => {
    const { inputs, outputs, slippage } = route.request().postDataJSON() as PendleConvertRequest;
    const ptIn = BigInt(inputs[0].amount);
    const output = {
      tokenOut: outputs[0],
      minTokenOut: 0n,
      tokenRedeemSy: outputs[0],
      pendleSwap: zeroAddress,
      swapData: PENDLE_EMPTY_SWAP_DATA
    };
    const { result } = await pub.simulateContract({
      account,
      address: router,
      abi: PENDLE_ROUTER_V4_ABI,
      functionName: 'swapExactPtForToken',
      args: [account, PT_SUSDS_MARKET_ADDRESS, ptIn, output, PENDLE_EMPTY_LIMIT],
      // The app quotes before the user approves the router.
      stateOverride: [
        {
          address: PT_SUSDS_PT_TOKEN,
          stateDiff: [{ slot: allowanceSlot, value: numberToHex(ptIn, { size: 32 }) }]
        }
      ]
    });
    const amountOut = result[0];
    const minTokenOut = (amountOut * BigInt(Math.round((1 - slippage) * 10_000))) / 10_000n;
    const json: PendleConvertResponseRaw = {
      action: 'swap',
      inputs,
      requiredApprovals: inputs,
      routes: [
        {
          contractParamInfo: {
            method: 'swapExactPtForToken',
            contractCallParamsName: ['receiver', 'market', 'exactPtIn', 'output', 'limit'],
            contractCallParams: [
              account,
              PT_SUSDS_MARKET_ADDRESS,
              ptIn.toString(),
              { ...output, minTokenOut: minTokenOut.toString() },
              {}
            ]
          },
          // The app never signs the API's own transaction.
          tx: { to: zeroAddress, data: '0x', from: account },
          outputs: [{ token: outputs[0], amount: amountOut.toString() }],
          data: { aggregatorType: 'VOID', priceImpact: 0 }
        }
      ]
    };
    await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json });
  });
}
