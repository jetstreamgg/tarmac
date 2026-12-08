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
import { useConfigContext } from '@/modules/config/hooks/useConfigContext';
import { useAmountToast, type AmountToastTitles } from '@/modules/ui/hooks/useAmountForm';
import { useSettledAmount } from '@/modules/ui/hooks/useSettledAmount';
import {
  MAX_PRICE_IMPACT_BPS_WITHOUT_WARNING,
  PRICE_ACKNOWLEDGEMENT_TOLERANCE_BPS
} from '../lib/providerNotice';
import { useStUsdsSlippage, type StUsdsSlippageCell } from './useStUsdsSlippage';
import { StUsdsAmountSummary } from '../components/StUsdsAmountSummary';
import type { StUsdsEngineParams, StUsdsLaunchFlow } from './useStUsdsLaunch';
import { useTransactionRunActive } from '@/modules/ui/hooks/useTransactionRunActive';

/** Seeds the form's initial amount (e.g. a Portfolio quick-deposit shortcut). */
export type StUsdsModalPreset = { amount?: string };

/** Minimized-toast titles, amount-aware (e.g. "10,000.00 USDS supplied!"). */
export type StUsdsToastTitles = AmountToastTitles;

// USDS and stUSDS are both 18-decimal on every deployment.
const DECIMALS = 18;

/**
 * The price a Curve route asks the user to accept: how far it is from the
 * protocol price ('premium' — above it on a supply, below it on a withdraw),
 * or, when it isn't worse than the protocol price by the threshold, the
 * trade's own price impact on the pool.
 */
export type StUsdsPriceAcknowledgement = { kind: 'premium' | 'impact'; bps: number };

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
  /** Price impact of the selected Curve quote (bps). */
  priceImpactBps: number | undefined;
  /** The price the checkbox names, when one needs accepting. */
  priceAcknowledgement: StUsdsPriceAcknowledgement | undefined;
  /** Curve route ≥0.5% off the protocol price or with ≥0.5% price impact — confirm requires the explicit checkbox. */
  needsImpactAcknowledgement: boolean;
  impactAccepted: boolean;
  setImpactAccepted: (checked: boolean) => void;
  /** The expert-module risks must be acknowledged on a first supply, and on every supply through Curve. */
  needsRiskAcknowledgement: boolean;
  riskAccepted: boolean;
  acceptRisk: (checked: boolean) => void;
  /** Slippage tolerance of the Curve route, for the grids; undefined on the native route. */
  slippageCell: StUsdsSlippageCell | undefined;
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
 * expert-risk acknowledgement (one-time on the native route, persisted via the
 * legacy `expertRiskDisclaimer*` config keys so prior acknowledgments carry
 * over; asked every time on the Curve route).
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
  const insufficient =
    !max &&
    availableKnown &&
    amount > 0n &&
    (isSupply ? amount > available : amount > available || amount > (withdrawBalanceLimit ?? available));

  // Route-level blocks the balance check can't see: both providers blocked, or
  // a supply above the module cap while Curve can't take it either.
  const blocked =
    debouncedAmount > 0n &&
    !providerSelection.isLoading &&
    (providerSelection.allProvidersBlocked ||
      (isSupply && moduleMaxSupplyAmount !== undefined && debouncedAmount > moduleMaxSupplyAmount));

  // Curve price gate: a route 0.5% or more off the protocol price, or with that
  // much price impact, requires the explicit "proceed anyway" check. The premium
  // is the selected Curve quote against the native one, the same figure the
  // route notice shows; with no native quote to compare it reads 0 and the
  // quote's own price impact stands in.
  // The acknowledgement is keyed to the price the checkbox named: it holds while
  // the price stays within a small tolerance of it or improves (no re-check
  // treadmill as a max withdraw drifts on the review screen), and lapses once
  // the price has moved past that. Explicit user edits still clear it in the
  // handlers below.
  const priceImpactBps = providerSelection.selectedQuote?.rateInfo.priceImpactBps;
  const premiumBps = Math.round(-providerSelection.rateDifferencePercent * 100);
  const priceAcknowledgement: StUsdsPriceAcknowledgement | undefined =
    !isCurveSelected || priceImpactBps === undefined || debouncedAmount === 0n
      ? undefined
      : premiumBps >= MAX_PRICE_IMPACT_BPS_WITHOUT_WARNING
        ? { kind: 'premium', bps: premiumBps }
        : priceImpactBps >= MAX_PRICE_IMPACT_BPS_WITHOUT_WARNING
          ? { kind: 'impact', bps: priceImpactBps }
          : undefined;
  const [acceptedPrice, setAcceptedPrice] = useState<StUsdsPriceAcknowledgement | null>(null);
  const impactAccepted =
    acceptedPrice !== null &&
    priceAcknowledgement !== undefined &&
    priceAcknowledgement.kind === acceptedPrice.kind &&
    priceAcknowledgement.bps <= acceptedPrice.bps + PRICE_ACKNOWLEDGEMENT_TOLERANCE_BPS;
  const setImpactAccepted = (checked: boolean) =>
    setAcceptedPrice(checked && priceAcknowledgement ? priceAcknowledgement : null);
  const needsImpactAcknowledgement = priceAcknowledgement !== undefined;

  const { slippageBps, slippageCell } = useStUsdsSlippage();

  // Expert-risk acknowledgement. On the native route it is asked once: the need
  // is captured at mount so the checkbox row doesn't vanish mid-session once the
  // config persists, and the legacy keys are reused so users who dismissed the
  // old banner skip it. A supply through Curve asks every time (APP-719).
  const { expertRiskDisclaimerShown, userConfig, updateUserConfig } = useConfigContext();
  const [firstTimeRisk] = useState(() => isSupply && !expertRiskDisclaimerShown);
  const needsRiskAcknowledgement = firstTimeRisk || (isSupply && isCurveSelected);
  const [riskAccepted, setRiskAccepted] = useState(false);
  const acceptRisk = (checked: boolean) => {
    setRiskAccepted(checked);
    if (checked && !expertRiskDisclaimerShown) {
      updateUserConfig({
        ...userConfig,
        expertRiskDisclaimerShown: true,
        expertRiskDisclaimerDismissed: true
      });
    }
  };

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
    // Any amount change invalidates a previous price-impact acknowledgement
    // (widget behavior — the impact is amount-specific).
    setImpactAccepted(false);
  };
  const setMaxAmount = () => {
    setValue(formatUnits(available, DECIMALS));
    // On withdraw, Max redeems the whole share balance; supply just fills the amount.
    setMax(!isSupply);
    setImpactAccepted(false);
  };
  // The 25/50/100% chips — 100% routes through Max so the withdraw keeps the
  // whole-share-balance redemption (no dust) the old Max link wired.
  const setPercentAmount = (pct: number) => {
    if (pct >= 100) return setMaxAmount();
    setMax(false);
    setValue(formatUnits((available * BigInt(pct)) / 100n, DECIMALS));
    setImpactAccepted(false);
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
    priceImpactBps,
    priceAcknowledgement,
    needsImpactAcknowledgement,
    impactAccepted,
    setImpactAccepted,
    needsRiskAcknowledgement,
    riskAccepted,
    acceptRisk,
    slippageCell: isCurveSelected ? slippageCell : undefined,
    slippageBps,
    toast,
    transactionScreenContent,
    onInput,
    setMaxAmount,
    setPercentAmount
  };
}
