import { browser } from '@wdio/globals';
import {
  createPublicClient,
  encodeAbiParameters,
  http,
  keccak256,
  numberToHex,
  zeroAddress,
  type Address
} from 'viem';
import { mainnet } from 'viem/chains';
import {
  PENDLE_API_BASE_URL,
  PENDLE_EMPTY_LIMIT,
  PENDLE_EMPTY_SWAP_DATA,
  PENDLE_ROUTER_V4_ABI,
  PENDLE_ROUTER_V4_ADDRESS
} from '@/hooks/pendle/constants';
import { usdsAddress } from '@/hooks/generated';
import { TENDERLY_CHAIN_ID } from '@/data/wagmi/config/testTenderlyChain';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { NetworkName } from '@/test/e2e/utils/constants';
import { PT_SUSDS_MARKET_ADDRESS, PT_SUSDS_PT_TOKEN } from '@/test/e2e/utils/pendleE2e';

const QUOTE_KEY = '__pendleWithdrawQuote';

/**
 * Answers Pendle's convert quote from the fork. The live API prices mainnet,
 * where this market has matured. Device Chrome cannot intercept the request
 * the way Playwright does, so the page fetch wrapper returns a quote built
 * from the request: PT-sUSDS early withdrawal defaults to USDS, and the
 * min-out has to match the form's slippage or the quote is refused.
 */
export async function installPendleWithdrawQuote(account: Address, amount: string) {
  const pub = createPublicClient({ transport: http(await getRpcUrlFromFile(NetworkName.mainnet)) });
  const router = PENDLE_ROUTER_V4_ADDRESS[mainnet.id];
  const ptIn = BigInt(amount) * 10n ** 18n;
  const ownerSlot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [account, 1n]));
  const allowanceSlot = keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [router, ownerSlot])
  );
  // sUSDS is not a PT-sUSDS withdrawal option. The form's first token is USDS.
  const usds = usdsAddress[TENDERLY_CHAIN_ID];
  const output = {
    tokenOut: usds,
    minTokenOut: 0n,
    tokenRedeemSy: usds,
    pendleSwap: zeroAddress,
    swapData: PENDLE_EMPTY_SWAP_DATA
  };
  const { result } = await pub.simulateContract({
    account,
    address: router,
    abi: PENDLE_ROUTER_V4_ABI,
    functionName: 'swapExactPtForToken',
    args: [account, PT_SUSDS_MARKET_ADDRESS, ptIn, output, PENDLE_EMPTY_LIMIT],
    stateOverride: [
      {
        address: PT_SUSDS_PT_TOKEN,
        stateDiff: [{ slot: allowanceSlot, value: numberToHex(ptIn, { size: 32 }) }]
      }
    ]
  });
  const stored = JSON.stringify({
    account,
    amount: ptIn.toString(),
    tokenOut: usds,
    amountOut: result[0].toString(),
    market: PT_SUSDS_MARKET_ADDRESS,
    pt: PT_SUSDS_PT_TOKEN
  });

  await browser.execute(
    (key: string, api: string, body: string) => {
      sessionStorage.setItem(key, body);
      sessionStorage.removeItem(`${key}:hits`);
      const page = window as Window & { __pendleQuoteInstalled?: boolean };
      if (page.__pendleQuoteInstalled) return;
      page.__pendleQuoteInstalled = true;
      const orig = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith(api) && url.includes('/convert')) {
          const raw = sessionStorage.getItem(key);
          if (raw) {
            const hits = Number(sessionStorage.getItem(`${key}:hits`) || '0') + 1;
            sessionStorage.setItem(`${key}:hits`, String(hits));
            const quote = JSON.parse(raw) as {
              account: string;
              amount: string;
              tokenOut: string;
              amountOut: string;
              market: string;
              pt: string;
            };
            const request = JSON.parse(String(init?.body ?? '{}')) as {
              slippage?: number;
              outputs?: string[];
              inputs?: { amount?: string }[];
            };
            const tokenOut = (request.outputs?.[0] ?? quote.tokenOut).toLowerCase();
            if (tokenOut !== quote.tokenOut.toLowerCase()) {
              return new Response(JSON.stringify({ message: `No fork quote for ${tokenOut}` }), {
                status: 502,
                headers: { 'content-type': 'application/json' }
              });
            }
            const slippage = typeof request.slippage === 'number' ? request.slippage : 0.002;
            const amountOut = BigInt(quote.amountOut);
            const minTokenOut = (amountOut * BigInt(Math.round((1 - slippage) * 10_000))) / 10_000n;
            const ptIn = request.inputs?.[0]?.amount ?? quote.amount;
            const json = {
              action: 'swap',
              inputs: [{ token: quote.pt, amount: ptIn }],
              requiredApprovals: [{ token: quote.pt, amount: ptIn }],
              routes: [
                {
                  contractParamInfo: {
                    method: 'swapExactPtForToken',
                    contractCallParamsName: ['receiver', 'market', 'exactPtIn', 'output', 'limit'],
                    contractCallParams: [
                      quote.account,
                      quote.market,
                      ptIn,
                      {
                        tokenOut: quote.tokenOut,
                        minTokenOut: minTokenOut.toString(),
                        tokenRedeemSy: quote.tokenOut,
                        pendleSwap: '0x0000000000000000000000000000000000000000',
                        swapData: {
                          swapType: 0,
                          extRouter: '0x0000000000000000000000000000000000000000',
                          extCalldata: '0x',
                          needScale: false
                        }
                      },
                      {}
                    ]
                  },
                  tx: {
                    to: '0x0000000000000000000000000000000000000000',
                    data: '0x',
                    from: quote.account
                  },
                  outputs: [{ token: quote.tokenOut, amount: quote.amountOut }],
                  data: { aggregatorType: 'VOID', priceImpact: 0 }
                }
              ]
            };
            return new Response(JSON.stringify(json), {
              status: 200,
              headers: { 'content-type': 'application/json', 'Access-Control-Allow-Origin': '*' }
            });
          }
        }
        return orig(input, init);
      };
    },
    QUOTE_KEY,
    `${PENDLE_API_BASE_URL}/v3/sdk/`,
    stored
  );
}
