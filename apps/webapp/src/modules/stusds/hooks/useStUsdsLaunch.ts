import { useMemo } from 'react';
import { t } from '@lingui/core/macro';
import {
  StUsdsDirection,
  StUsdsProviderType,
  useBatchCurveSwap,
  useBatchStUsdsDeposit,
  useCurveAllowance,
  useStUsdsAllowance,
  useStUsdsWithdraw
} from '@/hooks';
import { REFERRAL_CODE } from '@/lib/constants';
import { useTransaction } from '@/modules/ui/context/TransactionContext';
import { toLaunchResult, useShouldUseBatch, type EngineLaunchResult } from '@/modules/ui/hooks/engineLaunch';

export type StUsdsLaunchFlow = 'supply' | 'withdraw';

/** The engine inputs the modal body derives and spreads in. */
export interface StUsdsEngineParams {
  flow: StUsdsLaunchFlow;
  /** USDS amount — the input on supply, the desired output on withdraw. */
  amount: bigint;
  /** Withdraw Max → the native engine redeems the whole share balance (no dust). */
  max?: boolean;
  /** Routing decision from `useStUsdsProviderSelection` (native vs Curve). */
  selectedProvider: StUsdsProviderType;
  /** Quoted output for the selected route (stUSDS on supply, USDS on withdraw). */
  expectedOutput: bigint;
  /** Curve withdrawals: the stUSDS input the quote says is needed for `amount` USDS. */
  stUsdsAmount?: bigint;
  /** Curve routes: slippage tolerance in bps behind the swap's min-output. Defaults to the config's. */
  slippageBps?: number;
  /**
   * Form validity (amount entered, within balance, any product gate open). Gates the
   * engines' prepare-time simulation: an input the form already knows is invalid is
   * never simulated, so no RPC round trip and no Sentry event for a foregone revert.
   */
  enabled?: boolean;
}

export type UseStUsdsLaunchResult = EngineLaunchResult;

/**
 * The seam between the redesigned stUSDS modal and the (unmodified) engine
 * hooks — the stUSDS analogue of `useSavingsLaunch`/`useVaultLaunch`, carrying
 * the retired StUSDSWidget's provider routing verbatim:
 *  - supply, native  → `useBatchStUsdsDeposit` (approve → deposit)
 *  - supply, Curve   → `useBatchCurveSwap` SUPPLY (approve → exchange, min-output
 *                      slippage applied inside the engine at `slippageBps`)
 *  - withdraw, native → `useStUsdsWithdraw` (Max redeems shares to avoid dust)
 *  - withdraw, Curve  → `useBatchCurveSwap` WITHDRAW (stUSDS input from the quote)
 *
 * The engines own all calldata + their own allowance derivation; the allowance
 * reads here are READ ONLY and only label the approve steps (TanStack dedupes
 * them with the engines' own reads).
 */
export function useStUsdsLaunch({
  flow,
  amount,
  max = false,
  selectedProvider,
  expectedOutput,
  stUsdsAmount,
  slippageBps,
  enabled = true
}: StUsdsEngineParams): UseStUsdsLaunchResult {
  const { txCallbacks } = useTransaction();

  const shouldUseBatch = useShouldUseBatch();

  const isSupply = flow === 'supply';
  const isCurve = selectedProvider === StUsdsProviderType.CURVE;

  // READ ONLY — label the approve steps only. Same reads as the engines' own.
  const { data: nativeSupplyAllowance, error: nativeSupplyAllowanceError } = useStUsdsAllowance();
  const { data: curveUsdsAllowance, error: curveUsdsAllowanceError } = useCurveAllowance({ token: 'USDS' });
  const { data: curveStUsdsAllowance, error: curveStUsdsAllowanceError } = useCurveAllowance({
    token: 'stUSDS'
  });
  const withdrawAmount = stUsdsAmount ?? 0n;
  const needsAllowance = isSupply
    ? isCurve
      ? amount > 0n &&
        (curveUsdsAllowance !== undefined ? curveUsdsAllowance < amount : !!curveUsdsAllowanceError)
      : amount > 0n &&
        (nativeSupplyAllowance !== undefined ? nativeSupplyAllowance < amount : !!nativeSupplyAllowanceError)
    : isCurve
      ? withdrawAmount > 0n &&
        (curveStUsdsAllowance !== undefined
          ? curveStUsdsAllowance < withdrawAmount
          : !!curveStUsdsAllowanceError)
      : false;

  // All four engines are called unconditionally (hooks rules) and gated by
  // `enabled` to the active flow + route — the same routing the widget's
  // useStUsdsTransactions performed.
  const nativeDeposit = useBatchStUsdsDeposit({
    amount,
    referral: REFERRAL_CODE,
    shouldUseBatch,
    enabled: enabled && isSupply && !isCurve,
    ...txCallbacks
  });
  const nativeWithdraw = useStUsdsWithdraw({
    amount,
    max,
    enabled: enabled && !isSupply && !isCurve,
    ...txCallbacks
  });
  const curveSupply = useBatchCurveSwap({
    direction: StUsdsDirection.SUPPLY,
    inputAmount: amount,
    expectedOutput,
    slippageBps,
    shouldUseBatch,
    enabled: enabled && isSupply && isCurve,
    ...txCallbacks
  });
  // minOut must derive from the same quote that produced stUsdsAmount: on a max withdraw the UI
  // amount and the routed quote are seeded by separate provider selections and can diverge.
  // The zero check matters because calculateMinOutputWithSlippage has no guard of its own.
  const curveWithdraw = useBatchCurveSwap({
    direction: StUsdsDirection.WITHDRAW,
    inputAmount: stUsdsAmount ?? 0n,
    expectedOutput,
    slippageBps,
    shouldUseBatch,
    enabled: enabled && !isSupply && isCurve && (stUsdsAmount ?? 0n) > 0n && expectedOutput > 0n,
    ...txCallbacks
  });

  const activeHook = isSupply
    ? isCurve
      ? curveSupply
      : nativeDeposit
    : isCurve
      ? curveWithdraw
      : nativeWithdraw;

  // Step labels mirror the engine's call count so the indicator advances in
  // lockstep. The Curve swap is still "Supply"/"Withdraw" to the user — the
  // route is communicated by the provider notice, not the step names.
  const steps = useMemo<string[]>(() => {
    if (isSupply) return needsAllowance ? [t`Approve USDS`, t`Supply USDS`] : [t`Supply USDS`];
    return needsAllowance ? [t`Approve stUSDS`, t`Withdraw USDS`] : [t`Withdraw USDS`];
  }, [isSupply, needsAllowance]);

  return toLaunchResult(activeHook, steps);
}
