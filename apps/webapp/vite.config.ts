import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';

const { version: APP_VERSION } = JSON.parse(readFileSync('./package.json', 'utf-8'));
import react from '@vitejs/plugin-react';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import { configDefaults } from 'vitest/config';
import { lingui } from '@lingui/vite-plugin';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import simpleHtmlPlugin from 'vite-plugin-simple-html';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { preloadRouteChunks } from './vite.preloadRouteChunks';
import { forkIris, type ForkIrisRpcs } from './vite.forkIris';
import { tenderlyForkRpcUrl } from './src/data/wagmi/config/tenderlyForkRpc';
import { FORK_L2_NETWORKS } from './src/utils/chainId';

enum modeEnum {
  development = 'development',
  production = 'production'
}

/** The mock wallet burns on the vnets in tenderlyTestnetData.json. Iris has to read those. */
const mockWalletForkRpcs = (): ForkIrisRpcs | undefined => {
  if (process.env.VITE_USE_MOCK_WALLET !== 'true') return undefined;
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

// https://vitejs.dev/config/
export default ({ mode }: { mode: modeEnum }) => {
  process.env = { ...process.env, ...loadEnv(mode, process.cwd(), ['VITE_', 'SENTRY_']) };

  // Must match the release format in src/modules/sentry/init.ts
  const sentryEnvironment = process.env.VITE_SENTRY_ENVIRONMENT || process.env.VITE_ENV_NAME || 'development';
  const sentryRelease =
    process.env.VITE_SENTRY_RELEASE ||
    process.env.VITE_CF_PAGES_COMMIT_SHA ||
    `${APP_VERSION}-${sentryEnvironment}`;

  // Only generate and upload sourcemaps when all Sentry credentials are present
  const shouldUploadSourcemaps = !!(
    process.env.SENTRY_AUTH_TOKEN &&
    process.env.SENTRY_ORG &&
    process.env.SENTRY_PROJECT
  );

  const RPC_PROVIDER_TENDERLY = process.env.VITE_RPC_PROVIDER_TENDERLY || '';
  const TENDERLY_RPC_NAME = process.env.VITE_TENDERLY_RPC_NAME || '';
  const RPC_PROVIDER_TENDERLY_L2S = TENDERLY_RPC_NAME
    ? FORK_L2_NETWORKS.map(network => tenderlyForkRpcUrl(TENDERLY_RPC_NAME, network)).join(' ')
    : '';
  const PROXY_ORIGIN = process.env.VITE_PROXY_ORIGIN || '';
  // A path (`/__fork-iris`) is same-origin, already covered by 'self'. An absolute URL adds its origin.
  const CCTP_FORK_IRIS_ORIGIN = (() => {
    const value = process.env.VITE_CCTP_FORK_IRIS_URL;
    if (!value) return '';
    try {
      return new URL(value).origin;
    } catch {
      return '';
    }
  })();

  // TODO: Update the githubusercontent.com url when the terms document is ready in the right location
  // connect-src includes `data:` so the MetaMask SDK can fetch its embedded fox-logo SVG, which is
  // rendered in the center of the connection QR. Without it, the logo fetch fails and the QR renders blank.
  const CONTENT_SECURITY_POLICY = `
    default-src 'self';
    script-src 'self'
      https://static.cloudflareinsights.com
      https://challenges.cloudflare.com
      https://*.googletagmanager.com
      https://*.posthog.com https://e.sky.money;
    style-src 'self' 'unsafe-inline' https://*.posthog.com https://e.sky.money;
    img-src 'self' data: blob: https://explorer-api.walletconnect.com https://*.google-analytics.com https://*.googletagmanager.com https://*.posthog.com https://e.sky.money;
    font-src 'self';
    connect-src 'self' data:
      https://proxy.sky.money
      https://staging-proxy.sky.money
      ${PROXY_ORIGIN}
      ${RPC_PROVIDER_TENDERLY}
      ${RPC_PROVIDER_TENDERLY_L2S}
      ${CCTP_FORK_IRIS_ORIGIN}
      https://virtual.rpc.tenderly.co
      https://virtual.mainnet.rpc.tenderly.co
      https://virtual.base.rpc.tenderly.co
      https://virtual.arbitrum.rpc.tenderly.co
      https://virtual.optimism.rpc.tenderly.co
      https://virtual.unichain.rpc.tenderly.co
      https://virtual.mainnet.eu.rpc.tenderly.co
      https://virtual.base.eu.rpc.tenderly.co
      https://virtual.arbitrum.eu.rpc.tenderly.co
      https://virtual.optimism.eu.rpc.tenderly.co
      https://virtual.unichain.eu.rpc.tenderly.co
      https://mainnet.base.org
      https://safe-transaction-mainnet.safe.global
      https://safe-transaction-base.safe.global
      https://safe-transaction-arbitrum.safe.global
      https://safe-transaction-optimism.safe.global
      https://safe-transaction-unichain.safe.global
      https://api.safe.global
      https://chain-proxy.wallet.coinbase.com
      https://vote.makerdao.com
      https://vote.sky.money
      https://staging-api.sky.money
      https://api.sky.money
      https://info-sky.blockanalitica.com
      https://sky-tenderly.blockanalitica.com
      https://api.cow.fi/
      https://api.morpho.org/
      https://api.spark.fi
      https://api-v2.pendle.finance
      https://iris-api.circle.com
      https://*.google-analytics.com
      https://*.analytics.google.com
      https://*.googletagmanager.com
      wss://relay.walletconnect.com
      wss://relay.walletconnect.org
      https://pulse.walletconnect.org
      wss://www.walletlink.org
      https://explorer-api.walletconnect.com/
      https://api.web3modal.org
      https://enhanced-provider.rainbow.me
      https://mainnet.unichain.org/
      https://mainnet.optimism.io/
      https://mm-sdk-analytics.api.cx.metamask.io
      https://metamask-sdk.api.cx.metamask.io/evt
      https://a.markfi.xyz
      wss://metamask-sdk.api.cx.metamask.io
      wss://mm-sdk-relay.api.cx.metamask.io
      wss://nbstream.binance.com/wallet-connector
      https://*.jetstream-account.workers.dev
      cloudflareinsights.com
      https://*.posthog.com
      https://e.sky.money
      https://*.sentry.io
      https://*.ingest.sentry.io;
    frame-src 'self'
      https://verify.walletconnect.com
      https://verify.walletconnect.org
`;

  // Need to remove whitespaces otherwise the app won't build due to unsupported characters
  const parsedCSP = CONTENT_SECURITY_POLICY.replace(/\n/g, '');

  return defineConfig({
    server: {
      // vite default is 5173
      port: 3000,
      cors: {
        origin: [
          // Default option, allows localhost, 127.0.0.1 and ::1
          /^https?:\/\/(?:(?:[^:]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/,
          'https://app.safe.global'
        ]
      }
    },
    preview: {
      port: 3000
    },
    root: 'src',
    envDir: '../',
    define: {
      __APP_VERSION__: JSON.stringify(APP_VERSION)
    },
    build: {
      sourcemap: shouldUploadSourcemaps,
      outDir: '../dist',
      emptyOutDir: true,
      modulePreload: { polyfill: false },
      rolldownOptions: {
        output: {
          // Reown's appkit-ui dynamic-imports each Phosphor icon as its own chunk
          // (50+ per-icon files). Consolidating them shrinks the stale-chunk
          // surface area after deploys and trades 50 requests for 1.
          codeSplitting: {
            groups: [
              {
                name: 'phosphor-icons',
                test: /@phosphor-icons[\\/]webcomponents/
              }
            ]
          }
        }
      }
    },
    test: {
      exclude: [
        ...configDefaults.exclude,
        '**/test/e2e/tests/**',
        // Device specs drive Appium. The fast suite must not launch them.
        '**/test/appium/**',
        // Inlined hooks (formerly @jetstreamgg/sky-hooks) are vnet-backed integration tests.
        // They run via vitest.hooks.config.ts, not the fast suite below.
        path.resolve(__dirname, 'src/hooks/**/*.test.{ts,tsx}')
      ],
      globals: true,
      environment: 'happy-dom',
      setupFiles: [path.resolve(__dirname, 'src/test/setup.ts')]
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src')
      },
      // Dedupe wagmi/viem to prevent multiple instances causing WagmiProviderNotFoundError
      dedupe: ['wagmi', 'viem', '@tanstack/react-query', 'react', 'react-dom']
    },
    optimizeDeps: {
      // Optimize safe-apps-provider dependency to get rid of the Safe connector issue
      // and be able to connect Safe apps
      include: ['wagmi > @safe-global/safe-apps-provider']
    },
    plugins: [
      simpleHtmlPlugin({
        minify: true,
        inject: {
          tags: [
            {
              tag: 'meta',
              attrs: {
                'http-equiv': 'Content-Security-Policy',
                content: parsedCSP
              }
            }
          ]
        }
      }),
      nodePolyfills({
        globals: {
          process: false
        },
        include: ['buffer']
      }),
      // Must come before the react plugin so route files are transformed first
      //
      // preloadRouteChunks (below) maps flat, dot-named route files to URLs; a
      // routes layout it can't map (subfolders, route groups, ...) fails the build.
      tanstackRouter({
        target: 'react',
        routesDirectory: path.resolve(__dirname, 'src/routes'),
        generatedRouteTree: path.resolve(__dirname, 'src/routeTree.gen.ts'),
        autoCodeSplitting: true
      }),
      react(),
      tailwindcss(),
      preloadRouteChunks(),
      forkIris({
        l1Rpc: RPC_PROVIDER_TENDERLY,
        rpcName: TENDERLY_RPC_NAME,
        rpcs: mockWalletForkRpcs()
      }),
      lingui({ macroTransform: true }),
      sentryVitePlugin({
        applicationKey: 'sky-webapp',
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        authToken: process.env.SENTRY_AUTH_TOKEN,
        release: { name: sentryRelease },
        disable: !shouldUploadSourcemaps,
        sourcemaps: {
          filesToDeleteAfterUpload: ['**/*.map']
        }
      })
    ]
  });
};
