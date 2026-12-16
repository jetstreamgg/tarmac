import { browser } from '@wdio/globals';
import { getAddress, type Address, type Hex } from 'viem';
import { executeMockSafeTx, type MockSafeExecution, type MockSafeTx } from '@/test/e2e/utils/mockSafe';
import { NetworkName } from '@/test/e2e/utils/constants';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { MOCK_SAFE_STORAGE_KEY } from '@/test/e2e/utils/mockStorage';

const SWAP_PREFIX = 'bridgeCctpSwap:v1:';

type StoredCall = { to: Address; value: string; data: Hex };

type StoredTx = {
  network: NetworkName;
  safeTxHash: Hex;
  to: Address;
  value: string;
  data: Hex;
  operation: 0 | 1;
  safeTxGas: string;
  nonce: string;
  calls: StoredCall[];
  multiSendTransactions: Hex | null;
  submissionDate: string;
  execution: MockSafeExecution | null;
};

type SafeState = {
  safe: Address;
  owners: Address[];
  threshold: number;
  network: NetworkName;
  networks: NetworkName[];
  rpcUrls: Record<string, string>;
  txs: StoredTx[];
  unmocked: string[];
  failSafeInfoOn?: NetworkName[];
};

const sanitize = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const cleaned = message.replace(/https?:\/\/\S+/g, 'the fork');
  if (error instanceof Error) error.message = cleaned;
  return new Error(cleaned, { cause: error });
};

const readState = async (): Promise<SafeState> => {
  const state = await browser.execute(
    (key: string) => JSON.parse(sessionStorage.getItem(key) || 'null') as SafeState | null,
    MOCK_SAFE_STORAGE_KEY
  );
  if (!state) throw new Error('Mock Safe: no Safe is configured');
  return state;
};

const queuedOn = (state: SafeState) =>
  state.txs
    .filter(tx => tx.network === state.network && !tx.execution)
    .sort((a, b) => Number(BigInt(a.nonce) - BigInt(b.nonce)));

const toMock = (tx: StoredTx): MockSafeTx => ({
  network: tx.network,
  safeTxHash: tx.safeTxHash,
  to: tx.to,
  value: BigInt(tx.value),
  data: tx.data,
  operation: tx.operation,
  safeTxGas: BigInt(tx.safeTxGas),
  nonce: BigInt(tx.nonce),
  calls: tx.calls.map(call => ({ to: call.to, value: BigInt(call.value), data: call.data })),
  multiSendTransactions: tx.multiSendTransactions,
  submissionDate: tx.submissionDate,
  execution: null
});

/**
 * Stores a Safe for the next page load. The mock build's host then reconnects
 * as that Safe, and the transaction service is answered from this queue.
 */
export async function enableDeviceSafeMode({
  safe,
  owners,
  threshold = 1,
  network,
  networks
}: {
  safe: Address;
  owners: Address[];
  threshold?: number;
  network: NetworkName;
  networks: NetworkName[];
}) {
  // Every fork, not only the ones this Safe is deployed on. A destination check
  // reads code on a network where the proxy was never created and must get a 404.
  const rpcUrls: Record<string, string> = {};
  try {
    for (const chain of Object.values(NetworkName)) rpcUrls[chain] = await getRpcUrlFromFile(chain);
  } catch (error) {
    throw sanitize(error);
  }
  const state: SafeState = {
    safe: getAddress(safe),
    owners: owners.map(owner => getAddress(owner)),
    threshold,
    network,
    networks,
    rpcUrls,
    txs: [],
    unmocked: []
  };
  await browser.execute(
    (key: string, json: string) => sessionStorage.setItem(key, json),
    MOCK_SAFE_STORAGE_KEY,
    JSON.stringify(state)
  );
}

/** The destination Safe info read fails, as when that network's transaction service is down. */
export async function failSafeInfoOn(networks: NetworkName[]) {
  const updated = await browser.execute(
    (key: string, names: string[]) => {
      const state = JSON.parse(sessionStorage.getItem(key) || 'null') as SafeState | null;
      if (!state) return false;
      state.failSafeInfoOn = names as NetworkName[];
      sessionStorage.setItem(key, JSON.stringify(state));
      return true;
    },
    MOCK_SAFE_STORAGE_KEY,
    networks
  );
  if (!updated) throw new Error('Mock Safe: no Safe is configured');
}

export async function queuedSafeTxs(): Promise<StoredTx[]> {
  return queuedOn(await readState());
}

export async function waitForQueuedSafeTx(timeout = 60_000): Promise<StoredTx> {
  let tx: StoredTx | undefined;
  await browser.waitUntil(
    async () => {
      tx = queuedOn(await readState())[0];
      return Boolean(tx);
    },
    { timeout, interval: 500, timeoutMsg: 'Mock Safe: no transaction queued' }
  );
  return tx!;
}

/** Executes the queued Safe tx on the fork and records the receipt for the page. */
export async function executeQueuedSafeTx(safeTxHash?: Hex): Promise<Hex> {
  const state = await readState();
  const tx = safeTxHash
    ? state.txs.find(item => item.safeTxHash.toLowerCase() === safeTxHash.toLowerCase())
    : queuedOn(state)[0];
  if (!tx) throw new Error('Mock Safe: nothing to execute');
  if (tx.execution) throw new Error('Mock Safe: transaction already executed');
  let execution: MockSafeExecution;
  try {
    execution = await executeMockSafeTx(state.safe, toMock(tx), state.owners, state.threshold);
  } catch (error) {
    throw sanitize(error);
  }
  await browser.execute(
    (key: string, hash: string, next: MockSafeExecution) => {
      const current = JSON.parse(sessionStorage.getItem(key) || 'null') as SafeState | null;
      const item = current?.txs.find(entry => entry.safeTxHash.toLowerCase() === hash.toLowerCase());
      if (item) item.execution = next;
      if (current) sessionStorage.setItem(key, JSON.stringify(current));
    },
    MOCK_SAFE_STORAGE_KEY,
    tx.safeTxHash,
    execution
  );
  return execution.transactionHash;
}

/** The user picks another network in Safe{Wallet}. The Safe App reloads on it. */
export async function switchSafeNetwork(next: NetworkName) {
  const moved = await browser.execute(
    (key: string, network: string) => {
      const state = JSON.parse(sessionStorage.getItem(key) || 'null') as SafeState | null;
      if (!state?.networks.includes(network as NetworkName)) return false;
      state.network = network as NetworkName;
      sessionStorage.setItem(key, JSON.stringify(state));
      return true;
    },
    MOCK_SAFE_STORAGE_KEY,
    next
  );
  if (!moved) throw new Error(`Mock Safe: the Safe is not deployed on ${next}`);
  await browser.refresh();
}

export async function safeUnmockedRequests(): Promise<string[]> {
  return (await readState()).unmocked;
}

/** CCTP swaps the app kept across the mock storage clear. */
export async function keptCctpSwaps(): Promise<unknown[]> {
  return browser.execute(
    (prefix: string) =>
      Object.keys(localStorage)
        .filter(key => key.startsWith(prefix))
        .flatMap(key => JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[]),
    SWAP_PREFIX
  );
}
