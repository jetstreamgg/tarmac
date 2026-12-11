import { useMemo, useState, type ReactNode } from 'react';
import { useConnection } from 'wagmi';
import { formatUnits, parseUnits } from 'viem';
import {
  StUsdsDirection,
  StUsdsProviderType,
  useStUsdsCapacityData,
  useStUsdsData,
  useStUsdsProviderSelection,
  useStUsdsWithdrawBalances,
  withdrawalsUnavailableFor,
  type StUsdsProviderSelectionResult
} from '@/hooks';
import { calculateApyFromStr, formatNumber } from '@/utils';
import { parseAmountInput } from '@/lib/amountInput';
import { useAmountToast, type AmountToastTitles } from '@/modules/ui/hooks/useAmountForm';
import { useSettledAmount } from '@/modules/ui/hooks/useSettledAmount';
import {
  curveQuoteFailed as isCurveQuoteFailed,
  priceDifferencePercent,
  MAX_PREMIUM_BPS_WITHOUT_ACKNOWLEDGEMENT,
  PRICE_ACKNOWLEDGEMENT_TOLERANCE_BPS,
  hasProtocolPrice
} from '../lib/providerNotice';
import { useStUsdsSlippage } from './useStUsdsSlippage';
import type { StUsdsSlippageInput } from '../components/stUsdsModalRows';
import { StUsdsAmountSummary } from '../components/StUsdsAmountSummary';
import type { StUsdsEngineParams, StUsdsLaunchFlow } from './useStUsdsLaunch';
import { useTransactionRunActive } from '@/modules/ui/hooks/useTransactionRunActive';

/** Seeds the form's initial amount (e.g. a Portfolio quick-deposit shortcut). */
export type StUsdsModalPreset = { amount?: string };

/** Minimized-toast titles, amount-aware (e.g. "10,000.00 USDS supplied!"). */
export type StUsdsToastTitles = AmountToastTitles;

// USDS and stUSDS are both 18-decimal on every deployment.
const DECIMALS = 18;

// Reference amount for rate comparison when the input is empty — pre-selects
// the provider before user input to prevent UI flicker (widget behavior).
const REFERENCE_AMOUNT = parseUnits('1', DECIMALS);

export interface StUsdsTransactionForm {
  isConnected: boolean;
  isSupply: boolean;
  decimals: number;
  value: string;
  /** Debounce-settled USDS amount driving quotes + engine params. */
  amount: bigint;
  /** Spendable balance for the flow: USDS wallet balance / effective max withdraw. */
  available: bigint;
  /** The `available` read has resolved — display and validation wait on it. */
  availableKnown: boolean;
  isZero: boolean;
  insufficient: boolean;
  /** No route can take this amount (module cap / liquidity / both providers blocked). */
  blocked: boolean;
  /** Input typed but the debounced amount hasn't settled yet. */
  debouncePending: boolean;
  amountReady: boolean;
  /** Current module rate as a decimal fraction (e.g. 0.065), for the APY row. */
  rate: number | undefined;
  /** USDS-denominated position value, for the entry grid's before→after deltas. */
  position: bigint;
  /** 100% utilization: module liquidity is fully lent out (comms warnings). */
  withdrawalsUnavailable?: boolean;
  engineParams: StUsdsEngineParams;
  providerSelection: StUsdsProviderSelectionResult;
  /**
   * How far the Curve route is from the protocol price (bps) — above it on a
   * supply, below it on a withdraw — when it is 0.5% or more, so the confirm
   * requires the explicit checkbox. Undefined when nothing needs accepting.
   */
  premiumToAcceptBps: number | undefined;
  /**
   * Curve route with no protocol price to measure it against (the native quote
   * failed): the premium is unknown, so the confirm is held until it loads.
   */
  protocolPriceUnknown: boolean;
  /**
   * Curve is the only route but could not quote this amount (typically more than
   * the pool holds). There is no price to show or accept, and nothing to send.
   */
  curveQuoteFailed: boolean;
  priceAccepted: boolean;
  setPriceAccepted: (checked: boolean) => void;
  /** The expert-module risks, acknowledged on every supply whatever the route (APP-719). */
  riskAccepted: boolean;
  setRiskAccepted: (checked: boolean) => void;
  /** Slippage tolerance of the Curve route, for the grids; undefined on the native route. */
  slippageCell: StUsdsSlippageInput | undefined;
  /** Slippage tolerance in bps behind the Curve swap's min-output. */
  slippageBps: number;
  toast: StUsdsToastTitles;
  transactionScreenContent: ReactNode;
  onInput: (next: string) => void;
  setMaxAmount: () => void;
  setPercentAmount: (pct: number) => void;
}

/**
 * Shared form model for the stUSDS supply/withdraw modal — the stUSDS analogue
 * of `useSavingsTransactionForm`/`useVaultTransactionForm`, carrying the retired
 * widget's provider-aware derivations: the amount/Max state, native-vs-Curve
 * selection on the debounced amount, capacity/liquidity max limits, the
 * price acknowledgement gate, the Curve route's slippage tolerance, and the
 * expert-risk acknowledgement every supply asks for.
 */
export function useStUsdsTransactionForm({
  flow,
  preset
}: {
  flow: StUsdsLaunchFlow;
  preset?: StUsdsModalPreset;
}): StUsdsTransactionForm {
  const { isConnected } = useConnection();
  const isSupply = flow === 'supply';

  const [value, setValue] = useState(preset?.amount ?? '');
  // Withdraw-only: set by Max so the native engine redeems the whole share
  // balance (no dust) and the Curve quote runs in max mode.
  const [max, setMax] = useState(false);

  const { data: stUsdsData } = useStUsdsData();
  const { data: capacityData } = useStUsdsCapacityData();

  const {
    effectiveBalance: withdrawBalanceLimit,
    curveMaxWithdraw,
    selectedProvider: withdrawSelectedProvider,
    isLoading: withdrawBalancesLoading
  } = useStUsdsWithdrawBalances();

  // Native max withdraw is buffered against liquidity drift; the Curve max is
  // the pool quote for the full share balance.
  const nativeMaxWithdraw = stUsdsData?.userMaxWithdrawBuffered ?? 0n;
  const maxWithdrawAmount =
    withdrawSelectedProvider === StUsdsProviderType.CURVE
      ? (curveMaxWithdraw ?? nativeMaxWithdraw)
      : nativeMaxWithdraw;

  const available = isSupply ? (stUsdsData?.userUsdsBalance ?? 0n) : maxWithdrawAmount;

  // Withdraw Max is flag-driven (savings-form pattern): the engine redeems the
  // whole share balance / swaps the live quote, never the typed number, so the
  // displayed amount derives from the live max instead of a click-time
  // snapshot — the Curve quotes behind `available` refetch every 15s, and a
  // pure derivation keeps tracking them with no state rewrite to freeze,
  // invalidate, or misfire (the retired widget resynced with an effect).
  const displayValue = max && !isSupply ? formatUnits(available, DECIMALS) : value;
  const amount = parseAmountInput(displayValue, DECIMALS);
  const { debouncedAmount, debouncePending } = useSettledAmount(amount);

  const providerSelection = useStUsdsProviderSelection({
    amount: debouncedAmount,
    referenceAmount: REFERENCE_AMOUNT,
    direction: isSupply ? StUsdsDirection.SUPPLY : StUsdsDirection.WITHDRAW,
    userStUsdsBalance: stUsdsData?.userStUsdsBalance,
    isMax: max
  });
  const isCurveSelected = providerSelection.selectedProvider === StUsdsProviderType.CURVE;

  // If Curve can absorb the supply there's no protocol limit on the input;
  // otherwise the native module capacity caps it (widget behavior).
  const isCurveAvailableForSupply = providerSelection.curveProvider?.state?.canDeposit ?? false;
  const moduleMaxSupplyAmount = isCurveAvailableForSupply
    ? undefined
    : (providerSelection.nativeProvider?.state?.maxDeposit ?? capacityData?.remainingCapacityBuffered ?? 0n);

  const isZero = amount === 0n;
  // Never validate against the unresolved balance's 0n fallback.
  const availableKnown = isSupply
    ? stUsdsData?.userUsdsBalance !== undefined
    : stUsdsData !== undefined && !withdrawBalancesLoading;
  // A max withdraw bypasses the amount checks: the derived display can drift or
  // lag the debounce, but the flag — not the number — drives the redemption.
  // Once the typed amount routes through Curve, Curve's max is what limits it:
  // `available` can still be the native max the balances pick from a different
  // amount, which would refuse a route the notice has just announced.
  // While the typed amount is still settling the selection is the previous
  // amount's, so the route is unknown: only an amount neither route can take
  // is too high (Confirm holds on the debounce either way).
  const aboveNativeLimit = amount > available || amount > (withdrawBalanceLimit ?? available);
  const aboveCurveLimit = curveMaxWithdraw !== undefined ? amount > curveMaxWithdraw : aboveNativeLimit;
  const withdrawInsufficient = debouncePending
    ? aboveNativeLimit && aboveCurveLimit
    : isCurveSelected
      ? aboveCurveLimit
      : aboveNativeLimit;
  const insufficient =
    !max && availableKnown && amount > 0n && (isSupply ? amount > available : withdrawInsufficient);

  // Route-level blocks the balance check can't see: both providers blocked, or
  // a supply above the module cap while Curve can't take it either.
  const blocked =
    debouncedAmount > 0n &&
    !providerSelection.isLoading &&
    (providerSelection.allProvidersBlocked ||
      (isSupply && moduleMaxSupplyAmount !== undefined && debouncedAmount > moduleMaxSupplyAmount));

  // Curve price gate: a route 0.5% or more worse than the protocol price requires
  // the explicit "proceed anyway" check. The premium is the selected Curve quote
  // against the native one, the same figure the route notice shows. The trade's
  // own price impact on the pool is not gated separately (APP-719).
  // The acknowledgement is keyed to the price the checkbox named: it holds while
  // the price stays within a small tolerance of it or improves (no re-check
  // treadmill as a max withdraw drifts on the review screen), and lapses once
  // the price has moved past that. Explicit user edits still clear it in the
  // handlers below.
  const premiumBps = Math.round(-priceDifferencePercent(providerSelection.rateDifferencePercent, flow) * 100);
  const curveQuoted =
    isCurveSelected && providerSelection.selectedQuote !== undefined && debouncedAmount > 0n;
  const curveQuoteFailed =
    curveQuoted && !providerSelection.isLoading && isCurveQuoteFailed(providerSelection);
  const protocolPriceUnknown =
    curveQuoted && !providerSelection.isLoading && !curveQuoteFailed && !hasProtocolPrice(providerSelection);
  const premiumToAcceptBps =
    curveQuoted &&
    !curveQuoteFailed &&
    !protocolPriceUnknown &&
    premiumBps >= MAX_PREMIUM_BPS_WITHOUT_ACKNOWLEDGEMENT
      ? premiumBps
      : undefined;
  const [acceptedPremiumBps, setAcceptedPremiumBps] = useState<number | null>(null);
  const priceAccepted =
    acceptedPremiumBps !== null &&
    premiumToAcceptBps !== undefined &&
    premiumToAcceptBps <= acceptedPremiumBps + PRICE_ACKNOWLEDGEMENT_TOLERANCE_BPS;
  const setPriceAccepted = (checked: boolean) =>
    setAcceptedPremiumBps(checked ? (premiumToAcceptBps ?? null) : null);

  const { slippageBps, slippageCell } = useStUsdsSlippage();

  // Expert-risk acknowledgement: every supply asks for it, on either route, each
  // time the modal opens (APP-719) — nothing is remembered.
  const [riskAccepted, setRiskAccepted] = useState(false);

  // Max readiness needs a real max: zero (nothing to withdraw) or a still-loading
  // Curve max quote (whose transient fallback is the smaller native max) hold
  // the confirm rather than gating on the derived number. It also needs the
  // debounce to have settled at least once (`debouncedAmount > 0n`): the amount
  // surfaces (review grid, toasts) read the debounced value, which is still 0n
  // right after Max is clicked on a fresh form. Unlike the typed path's
  // `!debouncePending`, this doesn't re-gate on drift — a previous settled
  // value keeps it armed.
  const amountReady =
    isConnected &&
    !blocked &&
    (max
      ? available > 0n && !withdrawBalancesLoading && debouncedAmount > 0n
      : !isZero && availableKnown && !insufficient && !debouncePending);

  const rate = stUsdsData ? calculateApyFromStr(stUsdsData.moduleRate) / 100 : undefined;

  const onInput = (next: string) => {
    setMax(false);
    setValue(next);
    // Any amount change invalidates a previous price acknowledgement
    // (widget behavior — the price is amount-specific).
    setPriceAccepted(false);
  };
  const setMaxAmount = () => {
    setValue(formatUnits(available, DECIMALS));
    // On withdraw, Max redeems the whole share balance; supply just fills the amount.
    setMax(!isSupply);
    setPriceAccepted(false);
  };
  // The 25/50/100% chips — 100% routes through Max so the withdraw keeps the
  // whole-share-balance redemption (no dust) the old Max link wired.
  const setPercentAmount = (pct: number) => {
    if (pct >= 100) return setMaxAmount();
    setMax(false);
    setValue(formatUnits((available * BigInt(pct)) / 100n, DECIMALS));
    setPriceAccepted(false);
  };

  const runActive = useTransactionRunActive();
  const engineParams: StUsdsEngineParams = {
    flow,
    amount: debouncedAmount,
    max,
    selectedProvider: providerSelection.selectedProvider,
    expectedOutput: providerSelection.selectedQuote?.outputAmount ?? 0n,
    stUsdsAmount: providerSelection.selectedQuote?.stUsdsAmount,
    slippageBps,
    // Held on through a run the amount check no longer passes (see useTransactionRunActive).
    enabled: amountReady || runActive
  };

  const amountLabel = `${formatNumber(parseFloat(formatUnits(debouncedAmount, DECIMALS)), { maxDecimals: 2 })} USDS`;
  const toast = useAmountToast({ isSupply, amountLabel });

  // The from→to hero the review and wallet screens draw: supply is USDS →
  // quoted stUSDS; a withdraw redeems/swaps stUSDS (the quote's input) → USDS.
  // No quote (loading, refetching, all providers blocked) stays undefined so the
  // hero shows the placeholder instead of a fabricated 0.00 stUSDS.
  // Scalar deps keep the memo stable (matches the savings/vault forms).
  const quotedStUsds = isSupply
    ? providerSelection.selectedQuote?.outputAmount
    : providerSelection.selectedQuote?.inputAmount;
  const transactionScreenContent = useMemo(
    () => <StUsdsAmountSummary flow={flow} amount={debouncedAmount} stUsdsAmount={quotedStUsds} />,
    [flow, debouncedAmount, quotedStUsds]
  );

  return {
    isConnected,
    isSupply,
    decimals: DECIMALS,
    value: displayValue,
    amount: debouncedAmount,
    available,
    availableKnown,
    isZero,
    insufficient,
    blocked,
    debouncePending,
    amountReady,
    rate,
    position: stUsdsData?.userSuppliedUsds ?? 0n,
    withdrawalsUnavailable: withdrawalsUnavailableFor(
      'stusds',
      stUsdsData?.availableLiquidity,
      stUsdsData?.totalAssets
    ),
    engineParams,
    providerSelection,
    premiumToAcceptBps,
    protocolPriceUnknown,
    curveQuoteFailed,
    priceAccepted,
    setPriceAccepted,
    riskAccepted,
    setRiskAccepted,
    slippageCell: isCurveSelected ? slippageCell : undefined,
    slippageBps,
    toast,
    transactionScreenContent,
    onInput,
    setMaxAmount,
    setPercentAmount
  };
}
