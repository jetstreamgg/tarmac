import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { formatUnits, type Call } from 'viem';
import { useChainId } from 'wagmi';
import { t } from '@lingui/core/macro';
import { useModalFeeCell } from '@/modules/ui/hooks/useModalFeeCell';
import { formatNumber } from '@/utils';
import { TxStatus } from '@/modules/ui/lib/txStatus';
import { REFERRAL_CODE, NO_VALUE } from '@/lib/constants';
import { useTransaction } from '@/modules/ui/context/TransactionContext';
import { useResetUnfinishedRunOnClose } from '@/modules/ui/hooks/useResetUnfinishedRunOnClose';
import { useMinimizedSessionLock } from '@/modules/ui/hooks/useMinimizedSessionLock';
import { useBatchToggle } from '@/modules/ui/hooks/useBatchToggle';
import { enginePrepareErrorMessage } from '@/modules/ui/lib/enginePrepareErrorMessage';
import { TokenTransferHero } from '@/components/product/TokenTransferHero';
import { stepFailureDetail, type TransactionStep } from '@/modules/ui/components/transactionStepsModel';
import { usePsmConversion, type UsePsmConversionResult } from './usePsmConversion';
import { getPsmDecimalsForDirection, type PsmConversionDirection } from './usePsmConversion.helpers';
import { ConvertReviewContent } from '../components/ConvertReviewContent';
import { useNetworkName } from '@/modules/ui/hooks/useNetworkName';

export interface UseConvertLaunchParams {
  direction: PsmConversionDirection;
  /** Exact-in amount at the origin token's decimals (USDC 6 / USDS 18). */
  amount: bigint;
  /** Refetch balances / reset the form after a successful conversion. */
  onSuccess?: () => void;
  /**
   * Form validity (amount entered, within balance, any product gate open). Gates the
   * engines' prepare-time simulation: an input the form already knows is invalid is
   * never simulated, so no RPC round trip and no Sentry event for a foregone revert.
   */
  enabled?: boolean;
}

export interface UseConvertLaunchResult {
  /** Opens the "Review conversion" modal for the current direction + amount. */
  launch: () => void;
  /** The (unmodified) PSM engine state backing the launch — guards, amounts, tokens. */
  conversion: UsePsmConversionResult;
  /** Step labels: optional approve → convert, elided when allowance covers it. */
  steps: TransactionStep[];
  /** The form must not be edited: this flow's session is minimized (see useMinimizedSessionLock). */
  locked: boolean;
  /** Brings the minimized modal back. */
  restore: () => void;
}

/**
 * The single seam between the Convert page and `TransactionContext.launch()`
 * (mirrors `useSavingsLaunch`). One `usePsmConversion` instance receives the
 * context's `txCallbacks` and its `execute` becomes the modal's `onConfirm`, so the
 * previewed figures and the calldata can never diverge. The engine routes mainnet
 * (UsdsPsmWrapper sellGem/buyGem) vs L2 (PSM3 swapExactIn) internally and owns all
 * guards (halted / liquidity / fee) — this hook only describes the review modal.
 *
 * Review-first shape (the Pendle-redeem precedent): the swap form lives on the
 * page and stays mounted under the overlay, so the config carries only the
 * read-only `transactionContent` — no `entry`, no `backgroundContent`. While the
 * modal is open, `updateModalContent` keeps the confirm gating live.
 */
export function useConvertLaunch({
  direction,
  amount,
  onSuccess,
  enabled = true
}: UseConvertLaunchParams): UseConvertLaunchResult {
  const { launch: launchModal, updateModalContent, isModalOpen, txCallbacks, txStatus } = useTransaction();
  // Per-instance id so the provider ignores live updates from stale launches.
  const sessionId = useId();
  const chainId = useChainId();

  // Honour the user's batch toggle; the engine additionally gates on wallet
  // support + needsAllowance (a no-approval flow stays a single signature).
  const [batchEnabled] = useBatchToggle();

  const conversion = usePsmConversion({
    direction,
    amount,
    enabled,
    referralCode: REFERRAL_CODE,
    shouldUseBatch: !!batchEnabled,
    ...txCallbacks
  });
  // The allowance refetch is what drops a mined approve out of the next
  // launch's step list once a later leg fails (APP-563 #3).
  useResetUnfinishedRunOnClose(conversion.reset, conversion.mutateAllowance);
  const { locked, restore } = useMinimizedSessionLock(sessionId);

  const originSymbol = conversion.originToken?.symbol ?? '';
  const targetSymbol = conversion.targetToken?.symbol ?? '';
  const originDecimals = getPsmDecimalsForDirection(direction);
  const targetDecimals = getPsmDecimalsForDirection(
    direction === 'USDC_TO_USDS' ? 'USDS_TO_USDC' : 'USDC_TO_USDS'
  );
  const networkName = useNetworkName(chainId);

  // Step 1 renders "Approve ◉ USDS" via the steps model's tokenSymbol chip;
  // step 2 renders "Convert ◉ USDS to ◉ USDC" via the source→target pair chip
  // (Figma 1036:205564, two token icons side by side around a translated "to").
  const convertStep = useMemo<TransactionStep>(
    () => ({
      label: t`Convert`,
      tokenSymbol: originSymbol,
      targetTokenSymbol: targetSymbol,
      failureDetail: stepFailureDetail.convert(originSymbol)
    }),
    [originSymbol, targetSymbol]
  );
  const steps = useMemo<TransactionStep[]>(
    () =>
      conversion.needsAllowance
        ? [
            {
              label: t`Approve`,
              tokenSymbol: originSymbol,
              failureDetail: stepFailureDetail.approve(originSymbol)
            },
            convertStep
          ]
        : [convertStep],
    [conversion.needsAllowance, originSymbol, convertStep]
  );

  const confirmDisabled =
    amount === 0n || !!conversion.disabledReason || !conversion.prepared || conversion.isLoading;
  // This hook outlives the transaction (page-mounted), so pass null while the
  // form is idle — a stale execution error must not masquerade as a prepare
  // failure once the engine is disabled.
  const errorMessage = enginePrepareErrorMessage(
    conversion.prepared,
    amount > 0n ? conversion.prepareError : null
  );

  // Read-only: the row shows a dash until this resolves, and the confirm button never
  // waits on it.
  const feeCell = useModalFeeCell({
    calls: conversion.calls,
    chainId,
    shouldUseBatch: conversion.isBatch,
    enabled: enabled && amount > 0n
  });

  // Indirect onConfirm through a ref — the stored onConfirm can't be live-updated,
  // but the ref always points at the latest engine execute.
  const executeRef = useRef<() => void>(() => undefined);
  // Read by the provider at dispatch time (see `TransactionConfig.getNextCalls`
  // and `getConfirmDisabled`).
  const nextCallsRef = useRef<Call[]>([]);
  const confirmDisabledRef = useRef(true);
  const dispatchBlockedRef = useRef(false);
  // A layout effect, so a confirm click can never run the previous render's execute.
  useLayoutEffect(() => {
    executeRef.current = () => conversion.execute();
    nextCallsRef.current = conversion.nextCalls;
    confirmDisabledRef.current = confirmDisabled;
    dispatchBlockedRef.current = !!conversion.disabledReason;
  });

  // Engine reads (allowance / liquidity / halted flags) refetch on success before
  // the page-level refetch (balances + form reset) runs.
  const { mutatePocketBalance } = conversion;
  const handleSuccess = useCallback(() => {
    mutatePocketBalance();
    onSuccess?.();
  }, [mutatePocketBalance, onSuccess]);

  // Both nodes are memoised on their data (the Pendle-redeem precedent): they sit
  // in the live-update effect's deps, and fresh identities every render would make
  // that effect re-push into the (unmemoised) provider on each of its re-renders —
  // a continuous update loop while the review modal is open.
  const transactionContent = useMemo(
    () => (
      <ConvertReviewContent
        originSymbol={originSymbol}
        targetSymbol={targetSymbol}
        originAmount={amount}
        targetAmount={conversion.targetAmount}
        originDecimals={originDecimals}
        targetDecimals={targetDecimals}
        networkName={networkName}
        networkFee={feeCell.fee?.formatted ?? NO_VALUE}
        feeCell={feeCell}
      />
    ),
    [
      originSymbol,
      targetSymbol,
      amount,
      conversion.targetAmount,
      originDecimals,
      targetDecimals,
      networkName,
      // useModalFeeCell memoizes on the scalar fee fields, so its identity moves
      // exactly when a value the fee row reads changes — the one dep the open
      // modal needs to pick up fee updates without re-opening the update loop.
      feeCell
    ]
  );

  const amountLabel = `${formatNumber(parseFloat(formatUnits(amount, originDecimals)), { maxDecimals: 2 })} ${originSymbol}`;

  // Wallet/status screen (Figma 1036:205564): the same from → to hero as the
  // review screen, above the Approve/Convert steps.
  const transactionScreenContent = useMemo(
    () => (
      <TokenTransferHero
        from={{
          symbol: originSymbol,
          amount: formatNumber(parseFloat(formatUnits(amount, originDecimals)), {
            minDecimals: 2,
            maxDecimals: 2
          })
        }}
        to={{
          symbol: targetSymbol,
          amount: formatNumber(parseFloat(formatUnits(conversion.targetAmount, targetDecimals)), {
            minDecimals: 2,
            maxDecimals: 2
          })
        }}
        testId="convert-modal-screen-summary"
      />
    ),
    [originSymbol, targetSymbol, amount, conversion.targetAmount, originDecimals, targetDecimals]
  );

  const launch = useCallback(() => {
    launchModal({
      title: t`Review conversion`,
      // The wallet screen keeps the review title (Figma 1036:205564 draws
      // "Review conversion" above the steps, not a "Confirm …" variant).
      transactionTitle: t`Review conversion`,
      toast: {
        loading: t`Converting ${amountLabel}`,
        success: t`${amountLabel} converted to ${targetSymbol}!`,
        error: t`Conversion failed`
      },
      transactionContent,
      transactionScreenContent,
      steps,
      confirmLabel: t`Confirm`,
      confirmDisabled,
      errorMessage,
      onConfirm: () => executeRef.current(),
      getNextCalls: () => nextCallsRef.current,
      getConfirmDisabled: () => confirmDisabledRef.current,
      getDispatchBlocked: () => dispatchBlockedRef.current,
      onSuccess: handleSuccess,
      sessionId,
      // Both legs are $1-pegged (USDC/USDS); the amount is fixed at launch
      // (enhanced screening, APP-517).
      usdValue: Number(formatUnits(amount, originDecimals)),
      // Convert runs on every chain of `chainIdsForIntent(CONVERT_INTENT)`, but THIS
      // review was priced for the launch chain: the quote, allowance and PSM
      // addresses are the page's, resolved for `chainId`, and the modal has no
      // form to re-derive them. A wallet-side switch mid-review therefore has
      // to show the guard (APP-563 #4) rather than let a Confirm fire the old
      // figures on the new chain. `launch-chain` picks the copy that says so.
      supportedChainIds: [chainId],
      chainGuardReason: 'launch-chain',
      analytics: {
        widgetName: 'convert',
        flow: direction === 'USDC_TO_USDS' ? 'usdc-to-usds' : 'usds-to-usdc',
        action: 'convert',
        data: {
          module: 'convert',
          // Legacy props kept verbatim: prod volume insights filter convert_module + direction.
          convert_module: 'psm',
          direction,
          originToken: originSymbol,
          targetToken: targetSymbol,
          isBatchTx: conversion.isBatch,
          amount: Number(formatUnits(amount, originDecimals))
        }
      }
    });
  }, [
    launchModal,
    chainId,
    amountLabel,
    targetSymbol,
    transactionContent,
    transactionScreenContent,
    steps,
    confirmDisabled,
    errorMessage,
    handleSuccess,
    sessionId,
    direction,
    originSymbol,
    amount,
    originDecimals,
    conversion.isBatch
  ]);

  // Keep the open modal's gating + preview live while it still sits on the
  // review screen (amounts can't change mid-review — the form is under the
  // overlay — but prepared/allowance state can). Once Confirm fires the content
  // freezes: the post-success form reset must not blank the executed amounts
  // on the wallet/status screens.
  useEffect(() => {
    if (!isModalOpen || txStatus !== TxStatus.IDLE) return;
    updateModalContent(sessionId, {
      transactionContent,
      transactionScreenContent,
      confirmDisabled,
      errorMessage,
      steps
    });
  }, [
    isModalOpen,
    txStatus,
    sessionId,
    updateModalContent,
    transactionContent,
    transactionScreenContent,
    confirmDisabled,
    errorMessage,
    steps
  ]);

  return { launch, conversion, steps, locked, restore };
}
