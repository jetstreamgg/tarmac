import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useChainId, useConnection } from 'wagmi';
import { formatUnits } from 'viem';
import { t } from '@lingui/core/macro';
import {
  getTokenDecimals,
  TOKENS,
  useOverallSkyData,
  usePreviewSwapExactIn,
  usePreviewSwapExactOut,
  useReadSavingsUsds,
  useSavingsData,
  useTokenBalance,
  type Token
} from '@/hooks';
import { formatDecimalPercentage, formatNumber, isL2ChainId, math } from '@/utils';
import { REFERRAL_CODE, NO_VALUE } from '@/lib/constants';
import { useAmountForm, type AmountToastTitles } from '@/modules/ui/hooks/useAmountForm';
import { SavingsAmountSummary } from '../components/SavingsAmountSummary';
import {
  ORIGIN_TOKENS,
  MAINNET_SUPPLY_ORIGINS,
  L2_SUPPLY_ORIGINS,
  L2_WITHDRAW_ORIGINS,
  type OriginSymbol
} from '../components/SavingsOriginSelect';
import { useSavingsSupplyMinAmountOut } from './useSavingsSupplyMinAmountOut';
import { useUsdcSupplyGate, type UsdcSupplyBlockedReason } from './useUsdcSupplyGate';
import { usePsmLiquidityGate, type PsmLiquidityBlock } from './usePsmLiquidityGate';
import { type SavingsLaunchFlow, type UseSavingsLaunchParams } from './useSavingsLaunch';
import { useTransactionRunActive } from '@/modules/ui/hooks/useTransactionRunActive';

/** Seeds the form's initial amount/token (e.g. a Portfolio quick-deposit shortcut). */
export type SavingsModalPreset = {
  /** Raw amount string to seed the input (e.g. '100'). */
  amount?: string;
  /** Origin/destination token to preselect; must be valid for the flow/chain. Defaults to USDS. */
  token?: OriginSymbol;
};

/** Minimized-toast titles, amount-aware (e.g. "10,000.00 USDS supplied!"). */
export type SavingsToastTitles = AmountToastTitles;

/** The subset of `useSavingsLaunch` params the form derives — spread into the engine by each surface. */
export type SavingsEngineParams = Pick<
  UseSavingsLaunchParams,
  | 'flow'
  | 'originToken'
  | 'amount'
  | 'max'
  | 'referralCode'
  | 'minAmountOut'
  | 'sUsdsBalance'
  | 'minAmountOutForWithdrawAll'
  | 'maxAmountInForWithdraw'
  | 'enabled'
>;

export interface SavingsTransactionForm {
  // Connection / network / flow
  isConnected: boolean;
  isL2: boolean;
  isSupply: boolean;

  // Token selection
  originSymbol: OriginSymbol;
  originOptions: OriginSymbol[];
  originToken: Token;
  originDecimals: number;

  // Amount state + gating
  value: string;
  /** The parsed input, live — drives the immediate validation (`isZero` / `insufficient`). */
  amount: bigint;
  /** The amount after the 500ms settle — the value every network read, the engine, and the amount displays key on. */
  debouncedAmount: bigint;
  /** True while the typed amount is still settling — the confirm holds until the reads catch up. */
  debouncePending: boolean;
  max: boolean;
  /** Source balance for the active flow (wallet for supply; position / converted sUSDS for withdraw). */
  available: bigint;
  /** The `available` read has resolved — display and validation wait on it. */
  availableKnown: boolean;
  isZero: boolean;
  insufficient: boolean;
  /** True when the amount/connection gate is satisfied; combine with the engine's `prepared` for the submit gate. */
  amountReady: boolean;
  /**
   * Set when a mainnet USDC supply can't route through the PSM right now (cased
   * off / sell direction halted / nonzero fee). Blocks `amountReady`; the surface
   * renders the reason under the amount field.
   */
  usdcBlockedReason?: UsdcSupplyBlockedReason;
  /**
   * Set when an L2 swap would pay out more than the PSM3 holds of its output
   * token (the withdraw destination, or sUSDS on a supply). Blocks `amountReady`;
   * the surface renders the reason under the amount field.
   */
  psmLiquidityBlock?: PsmLiquidityBlock;

  // Display
  /** USDS-denominated savings balance (position). */
  position: bigint;
  /** Canonical Sky Savings Rate APY, formatted (e.g. "6.50%"). */
  apyDisplay: string;
  /**
   * The same rate as a decimal fraction (0.065 = 6.5%), or undefined while it
   * loads — the projection input behind the modals' "Est. earnings (1Y)".
   */
  rate?: number;
  /** Mainnet supply preview: sUSDS shares for the entered amount (when `enablePreview`). */
  previewShares?: bigint;

  // Engine + shared transaction content
  engineParams: SavingsEngineParams;
  /** Compact wallet/status-screen summary — identical across surfaces, so the form owns it. */
  transactionScreenContent: ReactNode;
  /** Amount-aware minimized-toast titles for the active flow. */
  toast: SavingsToastTitles;

  // Handlers
  onInput: (raw: string) => void;
  setMaxAmount: () => void;
  /** Set the amount to a percentage of the available balance; 100 routes through Max (no-dust withdraw). */
  setPercentAmount: (pct: number) => void;
  switchOrigin: (next: OriginSymbol) => void;
  /** Clear the amount + Max (keeps the selected token) — for a post-success reset. */
  clearAmount: () => void;
  /** Reset the amount, Max, and token back to USDS — for a flow (Supply/Withdraw) switch. */
  resetToUsds: () => void;
}

/**
 * The shared supply/withdraw form model for Sky Savings — the single source of
 * truth behind both savings supply surfaces: the inline no-position card
 * (`SavingsSupplyWithdrawPanel`) and the editable has-position modal body
 * (`SavingsModalForm`). It owns amount/Max/token state, resolves the origin token
 * and its options for the flow + network, runs the wallet/sUSDS balance and L2 PSM
 * preview reads, derives the spend gate, and maps all of it to the `useSavingsLaunch`
 * engine params. Surfaces stay thin: they render their own chrome and call
 * `useSavingsLaunch({ ...form.engineParams, ...surface content })`.
 *
 * Token choice (Figma `USDS ▾`):
 *  - mainnet supply   → USDS / DAI / USDC (DAI routes to upgrade-and-supply, USDC to
 *    the PSM-wrapper swap-and-supply; both end on the same deposit)
 *  - mainnet withdraw → USDS-only (static chip) — the PSM leg is supply-only, so a
 *    USDC exit is a withdraw to USDS followed by a Convert
 *  - L2 supply        → USDS / USDC (USDC swaps through the PSM)
 *  - L2 withdraw      → USDS / USDC destination choice (sUSDS swaps out to the picked token)
 *
 * Supply spends the wallet balance of the origin token; withdraw spends the position
 * (mainnet: the USDS savings balance; L2: the sUSDS balance converted to the chosen
 * destination token). A withdraw Max sets the `max` flag so the engine redeems the
 * whole position with no dust; the UI never computes the redeem amount. The L2 PSM
 * bounds (`minAmountOut` / `sUsdsBalance` / `minAmountOutForWithdrawAll` /
 * `maxAmountInForWithdraw`) are computed here and handed straight to the orchestrator;
 * they are no-ops on mainnet.
 */
export function useSavingsTransactionForm({
  flow,
  preset,
  enablePreview = false
}: {
  flow: SavingsLaunchFlow;
  /** Seeds the initial amount/token (e.g. a Portfolio quick-deposit). Read once on mount. */
  preset?: SavingsModalPreset;
  /** Run the mainnet-supply sUSDS preview read (the inline card's "You'll receive" projection). */
  enablePreview?: boolean;
}): SavingsTransactionForm {
  const isSupply = flow === 'supply';
  const chainId = useChainId();
  const { address, isConnected } = useConnection();
  const { data: savingsData } = useSavingsData();
  const { data: overall } = useOverallSkyData();
  const isL2 = isL2ChainId(chainId);

  const [pickedOrigin, setPickedOrigin] = useState<OriginSymbol>(preset?.token ?? 'USDS');

  // Supply always offers an origin choice (USDS/DAI mainnet, USDS/USDC L2); withdraw
  // offers a destination choice only on L2 (USDS/USDC). Mainnet withdraw → USDS-only
  // static chip.
  const showOriginSelect = isSupply || isL2;
  const origins = isSupply ? (isL2 ? L2_SUPPLY_ORIGINS : MAINNET_SUPPLY_ORIGINS) : L2_WITHDRAW_ORIGINS;
  const originOptions: OriginSymbol[] = showOriginSelect ? origins : ['USDS'];
  // The chain can change under an open modal — the entry grid now carries a
  // Network dropdown — and the origin sets differ by chain: DAI is mainnet-only.
  // Clamping the READ (rather than resetting the state) keeps a DAI pick
  // through a there-and-back chain switch, and costs no extra render. Without
  // it the Select's value falls outside its own items, which renders a blank
  // trigger, and `originToken` stays DAI: no address on Optimism or Unichain,
  // and bridged DAI on Base and Arbitrum, which the L2 PSM will not take.
  const originSymbol = originOptions.includes(pickedOrigin) ? pickedOrigin : originOptions[0];
  const originToken = showOriginSelect ? ORIGIN_TOKENS[originSymbol] : TOKENS.usds;
  const originDecimals = getTokenDecimals(originToken, chainId);

  const { data: walletBalance } = useTokenBalance({
    address,
    chainId,
    token: originToken.address[chainId]
  });
  // sUSDS token balance — the whole of it is swapped out on a max L2 withdraw.
  const { data: susdsBalance } = useTokenBalance({
    address,
    chainId,
    token: TOKENS.susds.address[chainId]
  });
  const position = savingsData?.userSavingsBalance ?? 0n;

  // L2 PSM bounds (no-ops on mainnet / where the flow doesn't use them):
  //  - minAmountOut: chi-projected sUSDS-out floor for an L2 supply (swapExactIn)
  //  - convertedBalance: the whole sUSDS balance valued in the destination token →
  //    the L2 withdraw source balance + the max-withdraw floor (swapExactIn)
  //  - maxAmountInForWithdraw: the sUSDS-in ceiling to take exactly `amount` out
  //    (specific L2 withdraw, swapExactOut)
  // Mainnet USDC supply swaps through the PSM wrapper before the deposit, so it
  // inherits the wrapper's live / halted / fee switches. No-op for every other
  // origin+network pair (the reads are disabled where the wrapper has no address).
  const isMainnetUsdc = isSupply && !isL2 && originSymbol === 'USDC';
  const usdcGate = useUsdcSupplyGate();
  const usdcBlockedReason = isMainnetUsdc ? usdcGate.blockedReason : undefined;
  // Hold the confirm until the PSM reads answer — a fee that hasn't loaded yet
  // would otherwise let a swap go out that leaves the deposit short. `useSavingsLaunch`
  // reads the same gate into the engine's `enabled`, so a blocked path can't execute
  // even if a surface forgets this; what lives here is the *user-facing* half —
  // the disabled confirm and the reason rendered under the amount field.
  const usdcGateReady = !isMainnetUsdc || (usdcGate.ready && !usdcGate.blockedReason);

  const convertedBalance = usePreviewSwapExactIn(susdsBalance?.value ?? 0n, TOKENS.susds, originToken);

  // Supply is capped by the wallet balance of the origin token; withdraw by the
  // position (mainnet: the USDS savings balance; L2: sUSDS converted to the
  // destination token).
  const available = isSupply ? (walletBalance?.value ?? 0n) : isL2 ? convertedBalance.value : position;
  // Never validate against the unresolved balance's 0n fallback. The L2 withdraw
  // balance is the sUSDS balance seen through the PSM preview — two reads, so it
  // waits on both (a 0n balance previews to 0n by definition and never loads).
  const availableKnown = isSupply
    ? walletBalance !== undefined
    : isL2
      ? susdsBalance !== undefined && !convertedBalance.isLoading
      : savingsData?.userSavingsBalance !== undefined;

  // The entered amount, seeded from `preset` on mount, keyed to the chain it
  // was entered ON. `max` is withdraw-only: set by Max so the engine redeems
  // the whole position (no dust), cleared the moment the user edits the amount.
  //
  // The chain can change under the open modal (the entry grid's Network
  // dropdown), and an amount is only meaningful on the chain it was entered
  // for: a Max carried across a switch would redeem the OTHER chain's whole
  // position while the hero still showed the old one, and a typed figure was
  // sized against the old chain's balance. So the read is clamped to the
  // entering chain (`entryKey`) — anything from another chain reads as empty —
  // the same way the origin pick above is clamped rather than reset.
  const {
    value,
    amount,
    debouncedAmount,
    debouncePending,
    max,
    isZero,
    toast,
    onInput,
    setMaxAmount,
    setPercentAmount,
    clearAmount: clearEnteredAmount
  } = useAmountForm({
    decimals: originDecimals,
    available,
    availableKnown,
    symbol: originToken.symbol,
    isSupply,
    preset,
    // Flag a max only for withdraw; supply just deposits exactly the input.
    maxRedeems: !isSupply,
    entryKey: chainId
  });

  const minAmountOut = useSavingsSupplyMinAmountOut({ amount: debouncedAmount, originToken });
  const { value: maxAmountInForWithdraw } = usePreviewSwapExactOut(
    debouncedAmount,
    TOKENS.susds,
    originToken
  );

  // The L2 PSM3 pays the swap out of its own balance, so an output above that
  // balance reverts. A withdraw pays the destination token: the typed amount, or
  // the whole converted balance on Max (which skips the balance check below, so
  // it needs its own figure here). A supply pays sUSDS, bounded below by the
  // min-out. Compared live for a withdraw, like `insufficient`.
  const liquidityGate = usePsmLiquidityGate({
    enabled: isL2,
    output: isSupply ? 'sUSDS' : originSymbol === 'USDC' ? 'USDC' : 'USDS',
    required: isSupply ? minAmountOut : max ? convertedBalance.value : amount
  });
  const psmLiquidityBlock = liquidityGate.block;

  // Mainnet supply preview: the USDS that reaches the vault → sUSDS shares via its
  // ERC-4626 convertToShares. USDS/DAI are already wad; a USDC amount is the 6-dec
  // input widened to the wad the PSM mints for it. Read-only; the supply still routes
  // through the engine. Gated off on L2 (its min-out row covers it).
  const supplyUsdsAmount = isMainnetUsdc ? math.convertUSDCtoWad(debouncedAmount) : debouncedAmount;
  const { data: previewSharesData } = useReadSavingsUsds({
    functionName: 'convertToShares',
    args: [supplyUsdsAmount],
    query: { enabled: enablePreview && isSupply && !isL2 && debouncedAmount > 0n }
  });
  const previewShares = typeof previewSharesData === 'bigint' ? previewSharesData : undefined;

  // The savings gate is wider than the shared one (`useAmountForm` computes
  // the plain rule): a max withdraw bypasses the balance check — the redeem is
  // driven by the flag, not the displayed (rounded) value — and a mainnet USDC
  // supply also waits on the PSM gate above, and an L2 swap on the PSM3 liquidity gate. A max withdraw of an empty position
  // is still zero and stays blocked. Like the shared gate, it waits for the amount
  // to settle so the confirm never arms on reads keyed to a stale amount.
  const insufficient = isConnected && !max && availableKnown && amount > available;
  const amountReady =
    isConnected &&
    usdcGateReady &&
    liquidityGate.ready &&
    !psmLiquidityBlock &&
    availableKnown &&
    !isZero &&
    !insufficient &&
    !debouncePending;

  const runActive = useTransactionRunActive();
  const engineParams: SavingsEngineParams = {
    flow,
    originToken,
    amount: debouncedAmount,
    // `max` only applies to withdraw — it redeems the whole sUSDS share balance on
    // mainnet or swapExactIn(whole sUSDS balance) on L2.
    max: !isSupply && max,
    referralCode: REFERRAL_CODE,
    minAmountOut,
    sUsdsBalance: susdsBalance?.value,
    minAmountOutForWithdrawAll: convertedBalance.value,
    maxAmountInForWithdraw,
    // Held on through a run the amount check no longer passes (see useTransactionRunActive).
    enabled: amountReady || runActive
  };

  // Compact summary for the wallet/status screen (Figma "Confirm in the wallet").
  // Identical across surfaces, so the form owns it; memoised on the amount/token/flow
  // so the modal's `updateModalContent` sync stays bounded. Drawn from the
  // debounced amount so what is shown is what gets signed.
  const amountDisplay = formatNumber(parseFloat(formatUnits(debouncedAmount, originDecimals)), {
    maxDecimals: 2
  });
  const transactionScreenContent = useMemo(
    () => (
      // No USD sub-line: the DS hero comps (1310:130565 / 859:36161) draw the
      // label + amount + badge only.
      <SavingsAmountSummary
        label={isSupply ? t`Supply amount` : t`Withdrawal amount`}
        amount={amountDisplay}
        symbol={originToken.symbol}
        dataTestId="savings-confirm-summary"
      />
    ),
    [isSupply, amountDisplay, originToken.symbol]
  );

  const rate = overall?.skySavingsRatecRate ? parseFloat(overall.skySavingsRatecRate) : undefined;
  const apyDisplay = rate !== undefined ? formatDecimalPercentage(rate) : NO_VALUE;

  // Switching the origin token resets the amount + Max (the previous amount was
  // denominated in the old token's balance/decimals).
  const switchOrigin = useCallback(
    (next: OriginSymbol) => {
      setPickedOrigin(next);
      clearEnteredAmount();
    },
    [clearEnteredAmount]
  );

  const clearAmount = clearEnteredAmount;

  const resetToUsds = useCallback(() => {
    setPickedOrigin('USDS');
    clearEnteredAmount();
  }, [clearEnteredAmount]);

  return {
    isConnected,
    isL2,
    isSupply,
    originSymbol,
    originOptions,
    originToken,
    originDecimals,
    value,
    amount,
    debouncedAmount,
    debouncePending,
    max,
    available,
    availableKnown,
    isZero,
    insufficient,
    amountReady,
    usdcBlockedReason,
    psmLiquidityBlock,
    position,
    apyDisplay,
    rate,
    previewShares,
    engineParams,
    transactionScreenContent,
    toast,
    onInput,
    setMaxAmount,
    setPercentAmount,
    switchOrigin,
    clearAmount,
    resetToUsds
  };
}
