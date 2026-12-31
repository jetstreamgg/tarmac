import { existsSync, readFileSync } from 'fs';
import path from 'path';
import type { Plugin } from 'vite';
import type { CctpL2NetworkId } from './src/modules/bridge/adapters/cctp/contracts';
import { FORK_IRIS_PATH } from './src/modules/bridge/adapters/cctp/iris';

const SERVER_MODULE = '/test/e2e/utils/forkIris.ts';

export type ForkIrisRpcs = { l1: string; l2: Record<CctpL2NetworkId, string> };

/**
 * The mock wallet burns on its own vnets, and only when a dev server is asked to
 * stand in for Iris (VITE_CCTP_FORK_IRIS_URL). Playwright leaves that unset and
 * stubs Circle, so this file is not read for those runs.
 */
const mockWalletForkRpcs = (): ForkIrisRpcs | undefined => {
  if (process.env.VITE_USE_MOCK_WALLET !== 'true' || !process.env.VITE_CCTP_FORK_IRIS_URL) return undefined;
  const file = path.resolve(__dirname, '../../tenderlyTestnetData.json');
  if (!existsSync(file)) return undefined;
  const data = JSON.parse(readFileSync(file, 'utf8')) as { NETWORK: string; TENDERLY_RPC_URL: string }[];
  const url = (network: string) => data.find(item => item.NETWORK === network)?.TENDERLY_RPC_URL;
  const l1 = url('mainnet');
  const l2 = {
    base: url('base'),
    optimism: url('optimism'),
    unichain: url('unichain'),
    arbitrum: url('arbitrum')
  };
  if (!l1 || Object.values(l2).some(rpc => !rpc)) return undefined;
  return { l1, l2: l2 as ForkIrisRpcs['l2'] };
};

/**
 * Dev server only: stands in for Iris on the Tenderly multichain fork, where
 * Circle never attests and Tenderly's CCTP relay is paused. Answers Iris's
 * GET /v2/messages/{sourceDomain}?transactionHash= under FORK_IRIS_PATH with
 * the burn signed by the test attesters (src/test/e2e/utils/forkIris.ts, loaded
 * on the server, so their keys never reach the page).
 */
export const forkIris = ({
  l1Rpc,
  rpcName,
  rpcs
}: {
  l1Rpc: string;
  rpcName: string;
  /** When the mock wallet burns on its own vnets, Iris has to read those, not the named environment. */
  rpcs?: ForkIrisRpcs;
}): Plugin => {
  const resolved = rpcs ?? mockWalletForkRpcs();
  return {
    name: 'fork-iris',
    apply: 'serve',
    configureServer(server) {
      let warned = false;
      server.middlewares.use(`${FORK_IRIS_PATH}/v2/messages`, async (req, res) => {
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(body));
        };
        if (req.method !== 'GET' || (!resolved && (!l1Rpc || !rpcName)))
          return send(404, { error: 'Not found' });
        const url = new URL(req.url ?? '/', 'http://localhost');
        const sourceDomain = Number(url.pathname.slice(1));
        const txHash = url.searchParams.get('transactionHash') ?? '';
        try {
          const { forkIrisClients, forkIrisClientsFromRpcs, forkIrisResponse } =
            await server.ssrLoadModule(SERVER_MODULE);
          const { status, body, warning } = await forkIrisResponse(
            resolved ? forkIrisClientsFromRpcs(resolved) : forkIrisClients(l1Rpc, rpcName),
            sourceDomain,
            txHash
          );
          if (warning && !warned) server.config.logger.warn(warning, { timestamp: true });
          warned ||= !!warning;
          send(status, body);
        } catch {
          // Iris failing: the app keeps the bridge waiting and polls again.
          send(502, { error: 'Fork read failed' });
        }
      });
    }
  };
};
