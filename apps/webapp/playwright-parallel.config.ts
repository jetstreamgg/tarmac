import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'src/test/e2e/tests',

  // Enable full parallelization
  fullyParallel: true,

  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 0 : 0,

  // Set number of parallel workers (configurable, default 6)
  workers: process.env.TEST_WORKERS ? parseInt(process.env.TEST_WORKERS) : 6,

  timeout: 120000,

  expect: {
    timeout: 15000
  },

  // Global setup and teardown for account pool management
  globalSetup: './src/test/e2e/global-setup-parallel.ts',

  reporter: [['html', { open: 'never' }], ['line'], ['json', { outputFile: 'test-results.json' }]],

  use: {
    baseURL: 'http://localhost:3000',
    trace: process.env.CI ? 'retain-on-failure' : 'on-first-retry',
    video: process.env.RECORD_VIDEO ? 'on' : 'off',
    // Add explicit viewport for all tests
    viewport: { width: 1920, height: 1080 },
    // Wait for network to be idle
    actionTimeout: 30000,
    navigationTimeout: 30000,
    screenshot: 'only-on-failure'
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1920, height: 1080 }
      },
      // All E2E tests - unified VNet fork (has Curve pool configured)
      // PR matrix = green track only: specs that pass against the V2 IA.
      // Excluded specs are tracked in src/test/e2e/e2e-migration.md and come
      // back one by one as they are rewritten (lockstep rule).
      testMatch: [
        '**/stake.spec.ts',
        '**/stake-mobile.spec.ts',
        '**/stake-onchain.spec.ts',
        '**/unstake-repay.spec.ts',
        '**/capped-osm-unstake.spec.ts',
        '**/app-loader.spec.ts',
        '**/landing.spec.ts',
        '**/network-switching.spec.ts',
        '**/shell-mobile.spec.ts',
        '**/portfolio.spec.ts',
        '**/earn-marketplace.spec.ts',
        '**/restricted-region.spec.ts',
        '**/restricted-region-withdraw.spec.ts',
        '**/mainnet-psm.spec.ts',
        '**/base-psm.spec.ts',
        '**/arbitrum-psm.spec.ts',
        '**/optimism-psm.spec.ts',
        '**/unichain-psm.spec.ts',
        '**/mainnet-savings.spec.ts',
        '**/mainnet-savings-parallel.spec.ts',
        '**/rewards.spec.ts',
        '**/vaults-morpho.spec.ts',
        '**/pendle.spec.ts',
        '**/stusds.spec.ts',
        '**/terms-signature-gate.spec.ts',
        '**/terms-check-failure.spec.ts',
        '**/address-screening.spec.ts',
        '**/base-savings.spec.ts',
        '**/arbitrum-savings.spec.ts',
        '**/optimism-savings.spec.ts',
        '**/unichain-savings.spec.ts',
        '**/sequential-tx.spec.ts',
        '**/batch-simulation.spec.ts',
        '**/safe-savings.spec.ts',
        '**/bridge-native.spec.ts',
        '**/bridge-native-activity.spec.ts',
        '**/bridge-native-arbitrum.spec.ts',
        '**/bridge-native-form.spec.ts',
        '**/bridge-native-pending.spec.ts',
        '**/bridge-native-safe.spec.ts',
        '**/bridge-native-wallets.spec.ts',
        '**/bridge-native-withdrawal.spec.ts',
        '**/bridge-cctp.spec.ts',
        '**/bridge-cctp-gate.spec.ts',
        '**/bridge-cctp-recovery.spec.ts',
        '**/bridge-cctp-safe.spec.ts'

        // The trade and upgrade specs are gone, not parked: their widgets were
        // deleted, so there is nothing left to rewrite them against.
      ]
    }
  ],

  webServer: {
    // Match CI: skip auth/ip checks so WalletChip doesn't block on unmocked /ip/status.
    // The terms endpoint matches CI too. An empty value makes checkTermsWithRetry
    // return before fetch, so a forced /check (terms-check-failure) never fires.
    // VITE_GEO_BYPASS off, over the workflow's own value: with it on the app never
    // asks for the region, and the geo mock (restricted or not) is never read.
    command:
      'VITE_GEO_BYPASS=false VITE_PARALLEL_TEST=true VITE_SKIP_AUTH_CHECK=true VITE_TERMS_ENDPOINT=https://staging-api.sky.money/terms-acceptance pnpm dev:mock',
    port: 3000,
    timeout: 120000,
    reuseExistingServer: !process.env.CI,
    // Wait for the server to be fully ready
    stdout: 'pipe',
    stderr: 'pipe'
  }
});
