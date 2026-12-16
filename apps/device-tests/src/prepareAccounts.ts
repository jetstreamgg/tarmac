import globalSetup from '@/test/e2e/global-setup-parallel';

// Same pre-run as Playwright: fund every pool address (or revert to that snapshot)
// and reset the account pool. Specs then claim one address each.
await globalSetup();
