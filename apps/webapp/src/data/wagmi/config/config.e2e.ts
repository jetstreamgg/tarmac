import { http, WalletRpcSchema, EIP1193Parameters, UserRejectedRequestError } from 'viem';
import { createConfig, createConnector, createStorage, noopStorage, CreateConnectorFn } from 'wagmi';
import { switchChain } from 'wagmi/actions';
import { getTestTenderlyChains, TENDERLY_CHAIN_ID } from './testTenderlyChain';
import { mock, MockParameters } from 'wagmi/connectors';
import {
  APPIUM_TEST_ACCOUNT_KEY,
  TEST_WALLET_ADDRESSES,
  getTestWalletAddress
} from '@/test/e2e/utils/testWallets';
import { arbitrum, base, optimism, unichain } from 'viem/chains';
import {
  installBrowserRpcShim,
  installMorphoLiquidityShim,
  installStakeIndexerShim,
  MORPHO_LIQUIDITY_KEY,
  STAKE_INDEXER_KEY
} from '@/test/e2e/utils/browserRpcShim';
import { installBrowserSafeHost } from '@/test/e2e/utils/browserSafeHost';
import { installComplianceMock } from '@/test/e2e/utils/complianceMock';
import { applyMockPageClock, clearMockLocalStorage } from '@/test/e2e/utils/mockStorage';
import { safeMock, type MockSafeHost } from './safeMockConnector';

const useMock = import.meta.env.VITE_USE_MOCK_WALLET === 'true';

function extendedMock(params: MockParameters) {
  return createConnector(config => {
    const baseMock = mock(params)(config);

    return {
      ...baseMock,
      async getProvider({ chainId } = {}) {
        const provider = await baseMock.getProvider({ chainId });

        // Create a proxy to intercept requests
        return new Proxy(provider, {
          get(target, prop) {
            if (prop === 'request') {
              return async (args: EIP1193Parameters<WalletRpcSchema>) => {
                // Log all requests to see what's being called
                console.log('extendedMock request:', args.method, args.params);

                // Handle wallet_getCapabilities method
                if (args.method === 'wallet_getCapabilities') {
                  return {
                    // Add capabilities for different chains
                    [TENDERLY_CHAIN_ID]: { atomic: { status: 'supported' } },
                    [base.id]: { atomic: { status: 'supported' } },
                    [arbitrum.id]: { atomic: { status: 'supported' } },
                    [optimism.id]: { atomic: { status: 'supported' } },
                    [unichain.id]: { atomic: { status: 'supported' } }
                  };
                }

                // Handle eth_requestAccounts method
                if (args.method === 'eth_requestAccounts') {
                  return params.accounts;
                }

                // Handle eth_accounts method
                if (args.method === 'eth_accounts') {
                  return params.accounts;
                }

                // Handle eth_chainId method
                // if (args.method === 'eth_chainId') {
                //   // Return the current chain ID as hex
                //   const chainIdHex = `0x${TENDERLY_CHAIN_ID.toString(16)}`;
                //   console.log(
                //     'eth_chainId returning:',
                //     chainIdHex,
                //     'for TENDERLY_CHAIN_ID:',
                //     TENDERLY_CHAIN_ID
                //   );
                //   return chainIdHex;
                // }

                // Handle wallet_sendCalls method
                if (args.method === 'wallet_sendCalls') {
                  // Get the original parameters
                  const params = args.params as any;
                  const calls = params[0].calls;
                  const from = params[0].from;
                  // change from address to the first account in the worker accounts
                  // const workerIndex = Number(import.meta.env.VITE_TEST_WORKER_INDEX || 0);
                  // const account = TEST_WALLET_ADDRESSES[workerIndex % TEST_WALLET_ADDRESSES.length];

                  // Create modified parameters with 'from' address included
                  const modifiedParams = [
                    {
                      ...params[0],
                      // from: account,
                      calls: calls.map((call: any) => ({
                        ...call,
                        ...(typeof from !== 'undefined' ? { from } : {})
                      }))
                    }
                  ];

                  // Call the original implementation with modified parameters
                  const modifiedArgs = {
                    method: args.method,
                    params: modifiedParams
                  } as EIP1193Parameters<WalletRpcSchema>;

                  const originalResult = await target.request(modifiedArgs);

                  return originalResult;
                }

                // For all other methods, use the original implementation
                return target.request(args);
              };
            }
            return target[prop as keyof typeof target];
          }
        });
      }
    };
  });
}

declare global {
  interface Window {
    __MOCK_SWITCH_CHAIN_ERROR__?: 'reject' | 'error';
    __MOCK_SWITCH_CHAIN_HANG__?: boolean;
    __MOCK_SWITCH_CHAIN__?: (chainName: string) => Promise<number>;
    __MOCK_PARK_WALLET_ON__?: (chainId: number) => void;
    __MOCK_APP_CHAIN__?: () => { id: number; name: string };
    __MOCK_SAFE_HOST__?: MockSafeHost;
  }
}

/**
 * Playwright hook for the wallet-doesn't-honor-the-switch paths: a test sets
 * `window.__MOCK_SWITCH_CHAIN_ERROR__` and the next switchChain call fails
 * the way a real wallet can — 'reject' throws viem's UserRejectedRequestError
 * (user dismissed the prompt), 'error' throws a -32002-style wallet failure
 * (request already pending). The flag is consumed by that failure, so a
 * retried switch on the same page succeeds without test cleanup.
 */
function consumeSwitchChainTestError(): Error | undefined {
  const mode = typeof window !== 'undefined' ? window.__MOCK_SWITCH_CHAIN_ERROR__ : undefined;
  if (!mode) return undefined;
  delete window.__MOCK_SWITCH_CHAIN_ERROR__;
  return mode === 'reject'
    ? new UserRejectedRequestError(new Error('Mock wallet: switch rejected by test hook.'))
    : Object.assign(new Error('Mock wallet: request already pending (test hook).'), { code: -32002 });
}

/**
 * Playwright hook for a wallet that never answers a switch at all: one stuck
 * "connecting" to the chain it is on, which neither honours nor refuses
 * `wallet_switchEthereumChain` (APP-591). While `window.__MOCK_SWITCH_CHAIN_HANG__`
 * is set, every switchChain call returns a promise that never settles. Unlike
 * the error hook it is not consumed — a stuck wallet stays stuck — so a test
 * clears it to let the wallet recover.
 */
const switchChainHangs = () => typeof window !== 'undefined' && window.__MOCK_SWITCH_CHAIN_HANG__ === true;

function withSwitchChainTestHook(createConnectorFn: CreateConnectorFn): CreateConnectorFn {
  return config => {
    const connector = createConnectorFn(config);
    return {
      ...connector,
      async switchChain(parameters) {
        if (switchChainHangs()) return new Promise<never>(() => {});
        const error = consumeSwitchChainTestError();
        if (error) throw error;
        return connector.switchChain!(parameters);
      }
    };
  };
}

// Get worker index from environment variable or window object
function getWorkerAccounts(): [`0x${string}`, ...`0x${string}`[]] {
  // First check if we have a specific account injected by the test.
  // Safari cannot install that init script, so the same value is also read from sessionStorage,
  // which a same-origin reload keeps.
  if (typeof window !== 'undefined') {
    const injected = (window as { __TEST_ACCOUNT__?: `0x${string}` }).__TEST_ACCOUNT__;
    if (injected) return [injected];
    try {
      const stored = window.sessionStorage.getItem(APPIUM_TEST_ACCOUNT_KEY);
      if (stored) return [stored as `0x${string}`];
    } catch {
      // about:blank denies storage.
    }
  }

  // Use the dynamic getTestWalletAddress function which handles:
  // - Custom addresses via env vars
  // - Seed-based generation
  // - Unlimited address generation
  const workerIndex = Number(import.meta.env.VITE_TEST_WORKER_INDEX || 0);
  const account = getTestWalletAddress(workerIndex);

  // For parallel execution, return only the worker's specific account
  // This ensures each worker uses a different account
  if (import.meta.env.VITE_PARALLEL_TEST === 'true') {
    return [account];
  }

  // For non-parallel tests, return all accounts (existing behavior)
  return TEST_WALLET_ADDRESSES as [`0x${string}`, ...`0x${string}`[]];
}

const appiumSession = () => {
  try {
    return window.sessionStorage.getItem(APPIUM_TEST_ACCOUNT_KEY) != null;
  } catch {
    return false;
  }
};

// Clear old wagmi storage to prevent cached address issues.
// Fetch wrappers install only after a device test has claimed an account. Playwright
// never sets that key, so its mock build keeps the plain storage wipe.
if (useMock && typeof window !== 'undefined' && window.localStorage) {
  if (appiumSession()) {
    // Safari cannot install an init script before the document. These read the
    // sessionStorage the device test published, and no-op when that key is empty.
    applyMockPageClock();
    clearMockLocalStorage();
    installBrowserRpcShim();
    try {
      if (window.sessionStorage.getItem(STAKE_INDEXER_KEY)) installStakeIndexerShim();
      if (window.sessionStorage.getItem(MORPHO_LIQUIDITY_KEY)) installMorphoLiquidityShim();
    } catch {
      // about:blank denies storage. The account check above already returned.
    }
    installBrowserSafeHost();
    installComplianceMock();
  } else {
    window.localStorage.clear();
  }
}

/**
 * The e2e wallet config, for builds with VITE_USE_MOCK_WALLET. A factory rather
 * than a module-scope config: App calls it only in mock mode, so a production
 * build drops this module and its test addresses instead of creating a third
 * wagmi config on every page load.
 */
export function createMockWagmiConfig() {
  const [tenderlyMainnet, tenderlyBase, tenderlyArbitrum, tenderlyOptimism, tenderlyUnichain] =
    getTestTenderlyChains();
  const workerAccounts = getWorkerAccounts();
  // Safe mode (APP-642): a spec that installs the Safe{Wallet} host binding gets a
  // third connector, `safe`, which reconnects on load the way the Safe iframe does.
  const safeHost = typeof window !== 'undefined' ? window.__MOCK_SAFE_HOST__ : undefined;

  const mockWagmiConfig = createConfig({
    chains: [tenderlyMainnet, tenderlyBase, tenderlyArbitrum, tenderlyOptimism, tenderlyUnichain],
    connectors: [
      withSwitchChainTestHook(
        mock({
          accounts: workerAccounts,
          features: {
            reconnect: false // Disable reconnect to prevent using old cached accounts
          }
        })
      ),
      // Mock connector that adds suport for batch transactions
      withSwitchChainTestHook(
        extendedMock({
          accounts: workerAccounts,
          features: {
            reconnect: false // Disable reconnect to prevent using old cached accounts
          }
        })
      ),
      ...(typeof safeHost === 'function' ? [safeMock({ host: safeHost })] : [])
    ],
    transports: {
      [tenderlyMainnet.id]: http(),
      [base.id]: http(),
      [arbitrum.id]: http(),
      [optimism.id]: http(),
      [unichain.id]: http()
    },
    storage: createStorage({
      storage: typeof window !== 'undefined' && window.localStorage ? window.localStorage : noopStorage,
      key: `wagmi-mock-v2-${(window as any).__WORKER_INDEX__ || import.meta.env.VITE_TEST_WORKER_INDEX || 0}`
    })
  });

  /**
   * Playwright hook for "the user changed network in their wallet" — the wallet's
   * own menu, with no app UI involved.
   *
   * This is the only way to model that scenario now. Switching in the app is
   * contextual: a product page (or a transaction modal) whose product runs on
   * more than one chain. From a mainnet-only page like /stake there is no control
   * to drive, which is precisely where the interesting behaviour lives — the app
   * must honour the wallet's choice and send the user somewhere the module works,
   * rather than prompting them straight back.
   */
  /**
   * The chain the app is on, for tests that used to read it out of `?network=`.
   *
   * That param was the app's chain — it named the current one and, by being
   * written, performed the switch — which made `toHaveURL(/network=…/)` a
   * legitimate way to wait for a switch to land. It is retired, so the store it
   * mirrored is what tests read now.
   */
  if (typeof window !== 'undefined') {
    window.__MOCK_APP_CHAIN__ = () => {
      const id = mockWagmiConfig.state.chainId;
      return { id, name: mockWagmiConfig.chains.find(c => c.id === id)?.name ?? String(id) };
    };

    window.__MOCK_SWITCH_CHAIN__ = async (chainName: string) => {
      // Case-insensitive: callers build the name from the lowercase `NetworkName`
      // enum (`Tenderly ${networkName}` → "Tenderly arbitrum"), and the URL the
      // helper then waits on is lowercased anyway. Matching the display string
      // exactly made the name a case-sensitive key it was never meant to be.
      const wanted = chainName.toLowerCase();
      const chain = mockWagmiConfig.chains.find(c => c.name.toLowerCase() === wanted);
      if (!chain) throw new Error(`Mock wallet: no configured chain named "${chainName}".`);
      await switchChain(mockWagmiConfig, { chainId: chain.id });
      return chain.id;
    };

    /**
     * Moves the wallet onto a chain the app does NOT configure (Polygon, say),
     * from the wallet's own menu. `__MOCK_SWITCH_CHAIN__` can't: wagmi's
     * `switchChain` only goes to configured chains. The connector's `change`
     * event is what a real wallet emits, so wagmi records the chain on the
     * connection while refusing to move `config.state.chainId` onto it — the
     * parked state the app has to handle.
     */
    window.__MOCK_PARK_WALLET_ON__ = (chainId: number) => {
      const { current, connections } = mockWagmiConfig.state;
      const connection = current ? connections.get(current) : undefined;
      if (!connection) throw new Error('Mock wallet: not connected.');
      connection.connector.emitter.emit('change', { chainId });
    };
  }

  return mockWagmiConfig;
}
