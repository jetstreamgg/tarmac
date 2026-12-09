import { Intent } from './enums';

/** The placeholder every product surface shows for a value it cannot source. */
export const NO_VALUE = '–';

// Navigation state (module, submodule, entity selection) lives in the path;
// these are the params that remain query-driven.
export enum QueryParams {
  Locale = 'lang',
  UrnIndex = 'urn_index',
  SourceToken = 'source_token',
  TargetToken = 'target_token',
  /**
   * Legacy. `network` was the app's chain — it named the current one and, by
   * being written, performed the switch. That is the wallet's job now. The key
   * survives so links minted while it was live still work: an incoming one is
   * honoured once by `useAppOrchestration` and then stripped. Nothing writes it.
   */
  Network = 'network',
  Flow = 'flow',
  StakeTab = 'stake_tab',
  Tab = 'tab',
  /**
   * The three URL-driven Earn Opportunities filters (APP-457). They live in the
   * search string rather than component state so history restores them — the
   * browser back button and the product page's "Back to products" both land on
   * an /earn entry that still carries them — while `retainOnNavigate` drops
   * them, which is what makes the navbar's Earn button a reset. The risk filter
   * is a saved preference and stays in localStorage.
   */
  /** Earn list supply-token filter, e.g. /earn?token=USDS. */
  Token = 'token',
  /** Earn list network filter, a chain slug: /earn?chain=ethereum. */
  Chain = 'chain',
  /** Earn list product-kind filter, e.g. /earn?product=savings. */
  Product = 'product',
  /**
   * Deep link to the Upgrade DAI/MKR modal, e.g. /?upgrade=mkr — consumed
   * (opened + stripped) by useUpgradeDeepLink on any module route.
   */
  Upgrade = 'upgrade',
  /** A CCTP claim link's source network and burn hash, e.g. /convert?tab=bridge&claim_network=base&claim_tx=0x… */
  ClaimNetwork = 'claim_network',
  ClaimTx = 'claim_tx'
}

export enum Environment {
  Production = 'production',
  Staging = 'staging',
  Development = 'development'
}

export const IntentMapping = {
  [Intent.BALANCES_INTENT]: 'balances',
  [Intent.UPGRADE_INTENT]: 'upgrade',
  [Intent.TRADE_INTENT]: 'trade',
  [Intent.SAVINGS_INTENT]: 'savings',
  [Intent.REWARDS_INTENT]: 'rewards',
  [Intent.STAKE_INTENT]: 'stake',
  [Intent.EXPERT_INTENT]: 'stusds',
  [Intent.VAULTS_INTENT]: 'vaults',
  [Intent.CONVERT_INTENT]: 'convert',
  [Intent.FIXED_INTENT]: 'fixed'
};

// Moved to a Lingui-free module so the engine layer can import them; re-exported
// here so existing import sites keep working.
export { COMING_SOON_MAP } from './chainAvailability';

export const ALLOWED_EXTERNAL_DOMAINS = [
  'sky.money',
  'app.sky.money',
  'docs.sky.money',
  'vote.sky.money',
  'upgrademkrtosky.skyeco.com',
  'jobs.ashbyhq.com',
  'immunefi.com'
];

export const IS_PRODUCTION_ENV = import.meta.env.VITE_ENV_NAME === Environment.Production;
export const IS_STAGING_ENV = import.meta.env.VITE_ENV_NAME === Environment.Staging;
export const IS_DEVELOPMENT_ENV = import.meta.env.VITE_ENV_NAME === Environment.Development;

export { USE_TESTNET_CONFIG } from '@/data/wagmi/config/testnetConfig';

// Feature flag for batch transactions
export const BATCH_TX_ENABLED = import.meta.env.VITE_BATCH_TX_ENABLED === 'true';

// Kill switch for routing stUSDS supply through the Curve pool. On unless explicitly
// set to 'false'; withdrawals keep the Curve route either way.
export const STUSDS_CURVE_SUPPLY_ENABLED = import.meta.env.VITE_STUSDS_CURVE_SUPPLY_ENABLED !== 'false';

export const REFERRAL_CODE: number = Number(import.meta.env.VITE_REFERRAL_CODE) || 0;

// The bundled-transaction legal notice lives in the docs, not in the app: a
// standalone page the user was navigated *out of* a transaction flow to reach
// read as a dead end (APP-456 #3). TODO: repoint at the dedicated bundled-
// transactions docs page once it is published — until then this lands on the
// Terms of Use, which is the document the notice itself cited.
export const BATCH_TX_LEGAL_NOTICE_URL = 'https://docs.sky.money/legal-terms';

// The current legal documents (APP-500). The T&C modal and the transaction
// signature step both link them.
export const TERMS_OF_USE_URL = 'https://docs.sky.money/legal/skybase-international/terms-of-use';
export const PRIVACY_POLICY_URL = 'https://docs.sky.money/legal/skybase-international/privacy-policy';

/** The "Learn more in the User Risk Documentation." target shared by every product About section. */
export const USER_RISKS_URL = 'https://docs.sky.money/user-risks';
/** Section 5.2 of the user risks doc: Vaults (built on Morpho). */
export const USER_RISKS_VAULTS_URL = `${USER_RISKS_URL}#id-5.2-vaults-built-on-morpho`;
/** Section 5.4 of the user risks doc: Staking and borrowing (including stUSDS). */
export const USER_RISKS_STUSDS_URL = `${USER_RISKS_URL}#id-5.4-staking-and-borrowing-including-stusds`;
export const BATCH_TX_SUPPORTED_WALLETS_URL = 'https://swiss-knife.xyz/7702beat';

// Deprecated Seal Engine (LockstakeEngine v1, MKR). The UI was removed; this address backs the
// static /seal-engine withdrawal guide. Mirrors the leftover `sealModuleAddress` in generated.ts,
// which is no longer in contracts.ts and will be dropped on the next codegen run.
export const SEAL_ENGINE_V1_ADDRESS = '0x2b16C07D5fD5cC701a0a871eae2aad6DA5fc8f12';

// LocalStorage keys
export const USER_SETTINGS_KEY = 'user-settings';
export const GOVERNANCE_MIGRATION_NOTIFICATION_KEY = 'governance-migration-notice-shown';
export const SPK_STAKING_NOTIFICATION_KEY = 'spk-staking-rewards-notice-shown';
export const USDS_SKY_REWARDS_NOTIFICATION_KEY = 'usds-sky-rewards-notice-shown';
export const SEAL_ENGINE_NOTIFICATION_KEY = 'seal-engine-position-notice-shown';

export const WALLET_ICONS = {
  metaMaskSDK: '/wallets/metamask.svg',
  baseAccount: '/wallets/baseAccount.svg',
  coinbaseWalletSDK: '/wallets/coinbaseWallet.svg',
  walletConnect: '/wallets/walletConnect.svg',
  safe: '/wallets/safe.svg',
  // Binance uses different IDs: 'wallet.binance.com' (our connector) vs 'com.binance.wallet' (EIP-6963 injected)
  'wallet.binance.com': '/wallets/binance.svg',
  'com.binance.wallet': '/wallets/binance.svg'
};
