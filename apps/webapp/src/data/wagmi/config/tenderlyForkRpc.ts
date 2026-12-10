// Zero-import so vite.config.ts and the node scripts can share it.

/**
 * Public RPC of one chain of a named Tenderly multichain environment. Its chains
 * share the RPC name; only the network label in the host changes.
 */
export const tenderlyForkRpcUrl = (rpcName: string, network: string): string =>
  `https://virtual.${network}.eu.rpc.tenderly.co/${rpcName}`;

/** Whether an RPC URL is a Tenderly virtual network's: a fork, in the dev build and in e2e alike. */
export const isTenderlyForkRpcUrl = (url: string | undefined): boolean =>
  !!url && /^https:\/\/virtual\.[^/]+\.rpc\.tenderly\.co\//.test(url);
