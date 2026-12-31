import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useChains, usePublicClient } from 'wagmi';
import type { Hex } from 'viem';
import { useQueryClient } from '@tanstack/react-query';
import { t } from '@lingui/core/macro';
import { NO_VALUE } from '@/lib/constants';
import { TransactionRefusedError } from '@/hooks/shared/useTransactionOutcome';
import {
  BP,
  useBreakpointIndex,
  useFeePerGas,
  useIsSafeWallet,
  useNetworkFee,
  usePrices,
  useTokenBalance
} from '@/hooks';
import { TxStatus } from '@/modules/ui/lib/txStatus';
import { useTransaction } from '@/modules/ui/context/TransactionContext';
import type { TxCallbacks } from '@/modules/ui/context/transactionContract';
import { useMinimizedSessionLock } from '@/modules/ui/hooks/useMinimizedSessionLock';
import { useSettledAmount } from '@/modules/ui/hooks/useSettledAmount';
import { useResetUnfinishedRunOnClose } from '@/modules/ui/hooks/useResetUnfinishedRunOnClose';
import { enginePrepareErrorMessage } from '@/modules/ui/lib/enginePrepareErrorMessage';
import { stepFailureDetail, type TransactionStep } from '@/modules/ui/components/transactionStepsModel';
import { BridgeReviewContent, BridgeTransferHero } from '../components/BridgeReviewContent';
import { formatEthCeil, formatMaxEthFee } from '../components/bridgeModalRows';
import { routeFallbackNotice } from '../components/bridgeRouteOptions';
import { BridgeRoutePicker } from '../components/BridgeRoutePicker';
import { notifyRouteFallback } from '../components/RouteFallbackToast';
import { runMockLegs } from '../adapters/mockAdapter';
import { bridgedAmount, formatExactUsds } from '../model/bridgeAmount';
import { guardChainId } from '../model/networks';
import { sendsToOther } from '../model/recipient';
import { applyProgress, createPendingBridge, failBundle } from '../model/pendingTransitions';
import { usdsToNumber } from '../model/usds';
import type { BridgeRoute, BridgeRouteKind } from '../model/types';
import { pendingBridgeStore } from '../store/pendingStore';
import { cctpSwapStore, type UnfinishedCctpSwap } from '../store/cctpSwapStore';
import { isUserRejectedRequestError } from '@/modules/utils/isUserRejectedRequestError';
import { clearSendIntent, markSendIntent } from '../store/sendIntentStore';
import { isStorageWritable } from '../store/storageWritable';
import { useIsSafeApp } from '@/hooks/wallet/useIsSafeApp';
import { withSourceRecording } from '../tracking/sourceRecording';
import { bundleDepositIn } from '../tracking/bundleDeposit';
import type { BridgeFormModel } from './useBridgeForm';
import { isNativeDepositNetwork, type NativeDepositNetwork } from '../adapters/nativeDeposit/contracts';
import { nativeDepositFunction, useNativeDepositLegs } from './useNativeDepositLegs';
import { nativeWithdrawalFunction, useNativeWithdrawalLegs } from './useNativeWithdrawalLegs';
import { cctpL2Contracts, isCctpL2Network, type CctpL2NetworkId } from '../adapters/cctp/contracts';
import { CCTP_BURN_FUNCTION, useCctpBurnLegs } from './useCctpBurnLegs';
import { usePendingScope } from './usePendingScope';
import { readsBalanceOn } from './balanceQueries';
import { useBridgeBatch } from './useBridgeBatch';
import { useBridgeRouteCards } from './useBridgeRouteCards';
import { CCTP_L2_CONVERT_FUNCTION, cctpBurnAmount } from '../adapters/cctp/calls';
import { destinationGas, routeFeeText } from '../model/routeCosts';
import {
  bridgeEventContext,
  bridgeTransactionAnalytics,
  type BridgeTracker
} from '../analytics/bridgeTracker';
import { useBridgeTrackerFactory } from '../analytics/useBridgeAnalytics';

const cctpUsds = (network: CctpL2NetworkId | undefined) =>
  network ? cctpL2Contracts(network).usds : undefined;

/** What the launch reads from the form. */
export type BridgeLaunchForm = Pick<
  BridgeFormModel,
  'amount' | 'from' | 'to' | 'route' | 'recipient' | 'isConnected' | 'reviewBlocked'
> &
  Partial<
    Pick<BridgeFormModel, 'senderIsContract' | 'routeOptions' | 'pickedRoute' | 'pickRoute' | 'forgetRoute'>
  >;

// Figma 05 and 62, under the active Approve step.
const approveDescription = (symbol: string) =>
  t`Allow the bridge to use this amount of ${symbol}. Your wallet will ask you to confirm.`;

const DETACHED: TxCallbacks = {
  onMutate: () => {},
  onStart: () => {},
  onSuccess: () => {},
  onError: () => {}
};

/**
 * The seam between the Bridge tab and `TransactionContext.launch()` (mirrors
 * `useConvertLaunch`). Confirm runs the source legs (approve + send) and
 * stores the pending bridge once the send is broadcast, or queued for a Safe.
 * Native deposits from Ethereum, native withdrawals and CCTP burns to Ethereum
 * run their real calls; the other routes run on the mock executor until their
 * tickets add theirs.
 * With `resume`, the burn continues a CCTP swap sent before, for that swap's USDC.
 */
export function useBridgeLaunch(form: BridgeLaunchForm, onSuccess?: () => void, resume?: UnfinishedCctpSwap) {
  const { launch: launchModal, updateModalContent, isModalOpen, txCallbacks, txStatus } = useTransaction();
  const sessionId = useId();
  const chains = useChains();
  const isSafe = useIsSafeWallet();
  const isSafeApp = useIsSafeApp();
  const queryClient = useQueryClient();
  const { account, scope, familyChainId } = usePendingScope();
  const { locked, restore } = useMinimizedSessionLock(sessionId);
  const { amount, from, to, route, recipient, forgetRoute } = form;
  // The legs simulate and price the amount once typing pauses; Confirm waits for it.
  const { debouncedAmount, debouncePending } = useSettledAmount(amount, `${from}:${to}`);

  const pinnedChainId = guardChainId({
    network: from,
    familyChainId,
    chainIds: chains.map(chain => chain.id)
  });

  // The deposit a Confirm started: its later legs run even if the form stops passing Review.
  const [runningTo, setRunningTo] = useState<NativeDepositNetwork | undefined>(undefined);
  const depositTo =
    runningTo ??
    (route?.kind === 'native' && from === 'ethereum' && isNativeDepositNetwork(to) ? to : undefined);
  const isNativeDeposit = depositTo !== undefined;
  const [runningBurn, setRunningBurn] = useState<CctpL2NetworkId | undefined>(undefined);
  const [runningWithdrawal, setRunningWithdrawal] = useState<NativeDepositNetwork | undefined>(undefined);
  const otherRunning = (running: 'deposit' | 'burn' | 'withdrawal') =>
    (running !== 'deposit' && runningTo !== undefined) ||
    (running !== 'burn' && runningBurn !== undefined) ||
    (running !== 'withdrawal' && runningWithdrawal !== undefined);
  const anyRunning = runningTo !== undefined || runningBurn !== undefined || runningWithdrawal !== undefined;
  const burnFrom =
    runningBurn ??
    (!otherRunning('burn') && route?.kind === 'cctp' && to === 'ethereum' && isCctpL2Network(from)
      ? from
      : undefined);
  const isCctpBurn = burnFrom !== undefined;
  const withdrawalFrom =
    runningWithdrawal ??
    (!otherRunning('withdrawal') &&
    route?.kind === 'native' &&
    to === 'ethereum' &&
    isNativeDepositNetwork(from)
      ? from
      : undefined);
  const isNativeWithdrawal = withdrawalFrom !== undefined;
  // From launch to the modal's close: the route the user didn't pick is only built for this Review's picker.
  const [reviewing, setReviewing] = useState(false);
  // The route the user didn't pick builds its calls too, for the picker's approvals and fee.
  const pickable = (kind: 'cctp' | 'native') =>
    reviewing &&
    !anyRunning &&
    !!form.routeOptions?.some(option => option.route.kind === kind && !option.unavailable);
  const previewBurnFrom = !isCctpBurn && isCctpL2Network(from) && pickable('cctp') ? from : undefined;
  const previewWithdrawalFrom =
    !isNativeWithdrawal && isNativeDepositNetwork(from) && pickable('native') ? from : undefined;
  // A route whose source legs are real calls.
  const isReal = isNativeDeposit || isCctpBurn || isNativeWithdrawal;
  // A CCTP claim is sent on Ethereum by the address it mints to.
  const claimedByOther = isCctpBurn && sendsToOther(recipient, account);
  const needsContractAccept = isCctpBurn && !claimedByOther && !!form.senderIsContract;
  const [contractAccepted, setContractAccepted] = useState(false);
  const contractUnaccepted = needsContractAccept && !contractAccepted;
  // Probed again on each Review.
  const [storageWritable, setStorageWritable] = useState(isStorageWritable);
  // The burn legs refuse it too: only this browser can bring the recipient the claim link again.
  const storageRefused = claimedByOther && !storageWritable;
  // The wallet's own bridge still goes, but only its claim link or hash finds it again.
  const storageNote = isCctpBurn && !claimedByOther && !storageWritable;
  const contractWallet = useMemo(
    () =>
      needsContractAccept ? { accepted: contractAccepted, onAcceptedChange: setContractAccepted } : undefined,
    [needsContractAccept, contractAccepted]
  );
  const ethereumChainId = guardChainId({
    network: 'ethereum',
    familyChainId,
    chainIds: chains.map(chain => chain.id)
  });
  // The session callbacks of the Confirm that started the legs.
  const legCallbacksRef = useRef<TxCallbacks>(txCallbacks);
  const { batch, batchPending } = useBridgeBatch();
  // The wallet's id of the bundle it just accepted, set right before the bundle's onStart records it.
  const callsIdRef = useRef<string | undefined>(undefined);
  const sourceClient = usePublicClient({ chainId: pinnedChainId });
  const deposit = useNativeDepositLegs({
    enabled: isNativeDeposit && form.isConnected && (runningTo !== undefined || !form.reviewBlocked),
    // Any network while disabled.
    to: depositTo ?? 'arbitrum',
    chainId: pinnedChainId,
    account,
    recipient,
    amount: debouncedAmount,
    isSafeApp,
    batch,
    batchPending,
    onCallsSent: id => {
      callsIdRef.current = id;
    },
    getCallbacks: () => legCallbacksRef.current
  });
  const burn = useCctpBurnLegs({
    enabled:
      (isCctpBurn || previewBurnFrom !== undefined) &&
      form.isConnected &&
      (runningBurn !== undefined || !form.reviewBlocked),
    // Any network while disabled.
    from: burnFrom ?? previewBurnFrom ?? 'base',
    chainId: pinnedChainId,
    ethereumChainId,
    account,
    recipient,
    amount: debouncedAmount,
    scope,
    resume,
    storageWritable,
    isSafeApp,
    isSafeWallet: isSafe,
    batch,
    batchPending,
    onCallsSent: id => {
      callsIdRef.current = id;
    },
    getCallbacks: () => legCallbacksRef.current
  });
  const withdrawal = useNativeWithdrawalLegs({
    enabled:
      (isNativeWithdrawal || previewWithdrawalFrom !== undefined) &&
      form.isConnected &&
      (runningWithdrawal !== undefined || !form.reviewBlocked),
    // Any network while disabled.
    from: withdrawalFrom ?? previewWithdrawalFrom ?? 'base',
    chainId: pinnedChainId,
    account,
    recipient,
    amount: debouncedAmount,
    isSafeApp,
    batch,
    batchPending,
    onCallsSent: id => {
      callsIdRef.current = id;
    },
    getCallbacks: () => legCallbacksRef.current
  });
  const legs = isCctpBurn ? burn : isNativeWithdrawal ? withdrawal : deposit;
  const { reset: resetDeposit } = deposit;
  const { reset: resetBurn } = burn;
  const { reset: resetWithdrawal } = withdrawal;
  const { refetchAllowance } = legs;
  // The Arbitrum ticket's ETH comes from the sender on Ethereum; unknown while loading, so Confirm waits.
  const { data: ethBalance } = useTokenBalance({
    address: account,
    chainId: pinnedChainId ?? 0,
    isNative: true,
    enabled: depositTo === 'arbitrum' && pinnedChainId !== undefined
  });
  const feeShort =
    depositTo === 'arbitrum' &&
    deposit.maxFee !== undefined &&
    (ethBalance === undefined || ethBalance.value < deposit.maxFee);
  const resetRun = useCallback(
    (onCleared?: () => void) => {
      setRunningTo(undefined);
      setRunningBurn(undefined);
      setRunningWithdrawal(undefined);
      // The reads refresh once the active engine's write still out has landed.
      const active = isCctpBurn ? resetBurn : isNativeWithdrawal ? resetWithdrawal : resetDeposit;
      for (const reset of [resetBurn, resetWithdrawal, resetDeposit]) if (reset !== active) reset();
      active(onCleared);
    },
    [isCctpBurn, isNativeWithdrawal, resetDeposit, resetBurn, resetWithdrawal]
  );
  // A run that stopped after its swap or approve mined moved funds on the source chain too.
  const refetchReads = useCallback(() => {
    refetchAllowance();
    if (pinnedChainId !== undefined)
      void queryClient.invalidateQueries({ predicate: readsBalanceOn(pinnedChainId) });
  }, [refetchAllowance, pinnedChainId, queryClient]);
  useResetUnfinishedRunOnClose(resetRun, refetchReads);

  // Only the source-side legs run here; destination actions are their own modal.
  const routeActions = useMemo(
    () => (route?.steps ?? []).filter(step => step.network === from).map(step => step.action),
    [route, from]
  );
  // A real deposit or withdrawal approves only when its allowance is short.
  const needsApprove = isNativeWithdrawal ? withdrawal.needsApprove : deposit.needsApprove;
  const sourceActions = useMemo(
    () =>
      isNativeDeposit || isNativeWithdrawal
        ? routeActions.filter(action => action !== 'approve' || needsApprove)
        : routeActions,
    [isNativeDeposit, isNativeWithdrawal, routeActions, needsApprove]
  );
  // A burn signs one step per call: its approves, the swap to USDC and the burn.
  const burnSteps = useMemo<TransactionStep[]>(
    () =>
      burn.calls.map(call => {
        const { functionName, to: target } = call as { functionName?: string; to?: string };
        if (functionName === 'swapExactIn')
          return {
            label: t`Convert`,
            tokenSymbol: 'USDS',
            targetTokenSymbol: 'USDC',
            failureDetail: stepFailureDetail.convert('USDS')
          };
        if (functionName === CCTP_BURN_FUNCTION)
          return { label: t`Bridge`, tokenSymbol: 'USDC', failureDetail: t`The USDC hasn't been bridged.` };
        const symbol = target?.toLowerCase() === cctpUsds(burnFrom)?.toLowerCase() ? 'USDS' : 'USDC';
        return {
          label: t`Approve`,
          tokenSymbol: symbol,
          description: approveDescription(symbol),
          failureDetail: stepFailureDetail.approve(symbol)
        };
      }),
    [burn.calls, burnFrom]
  );
  const steps = useMemo<TransactionStep[]>(
    () =>
      isCctpBurn && burnSteps.length > 0
        ? burnSteps
        : sourceActions.map(action =>
            action === 'approve'
              ? {
                  label: t`Approve`,
                  tokenSymbol: 'USDS',
                  description: approveDescription('USDS'),
                  failureDetail: stepFailureDetail.approve('USDS')
                }
              : { label: t`Bridge`, tokenSymbol: 'USDS', failureDetail: t`The USDS hasn't been bridged.` }
          ),
    [isCctpBurn, burnSteps, sourceActions]
  );

  const callbacksRef = useRef(txCallbacks);
  const executeRef = useRef<() => void>(() => undefined);
  const newTracker = useBridgeTrackerFactory();
  // What the modal's analytics report: the latest Confirm's run.
  const trackerRef = useRef<BridgeTracker | undefined>(undefined);
  // The chain the open modal guards; the source legs must run on it.
  const launchedChainIdRef = useRef<number | undefined>(undefined);
  // The route the Review shows: the one it opened on, then each one the user picks.
  const reviewedRouteRef = useRef<{ kind?: BridgeRouteKind; picked?: BridgeRouteKind }>({});
  // The route the run's first Confirm sent: a Retry after a mined leg resumes it, whatever the form resolves since.
  const runRouteRef = useRef<BridgeRoute | undefined>(undefined);
  // The account the Review was opened for; only it may sign the legs.
  const launchedAccountRef = useRef<string | undefined>(undefined);
  // Read at launch: connect-then-act calls a launch from before the wallet connected.
  const accountRef = useRef(account);
  const scopeRef = useRef(scope);
  // Set once a bridge leg from here is broadcast, queued or executed, unless a later Review confirmed; Confirm and Retry then send nothing.
  const sentRef = useRef(false);
  // Advanced by each Review: a prompt from an earlier Review signed late marks this one sent only until it confirms.
  const launchRef = useRef(0);
  // The Review of the latest Confirm.
  const confirmedLaunchRef = useRef(0);
  // A Confirm whose bridge leg wasn't sent ends with its modal, so the next Review can't resume it.
  const wasOpenRef = useRef(isModalOpen);
  useEffect(() => {
    const closed = wasOpenRef.current && !isModalOpen;
    wasOpenRef.current = isModalOpen;
    // A route picked in this Review isn't the next one's: a stale SkyLink pick would hold funds for days.
    if (closed) {
      forgetRoute?.();
      setReviewing(false);
    }
    if (!closed || !anyRunning || sentRef.current) return;
    // A write still out lands before the reads refresh.
    resetRun(refetchReads);
  }, [isModalOpen, anyRunning, resetRun, refetchReads, forgetRoute]);
  // The burns this Review sent, by every id the burn legs link to its swap: one that failed leaves Retry to continue.
  const ownBurnsRef = useRef<string[]>([]);
  // The bridge sent here whose flow ended with no verdict; a new Review must not send again while it is pending.
  const unresolvedRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    callbacksRef.current = txCallbacks;
    accountRef.current = account;
    scopeRef.current = scope;
    if (form.pickedRoute !== reviewedRouteRef.current.picked)
      reviewedRouteRef.current = { kind: route?.kind, picked: form.pickedRoute };
    // As TransactionContext's Retry after a mined step: the run itself moved the balances the Review checks.
    const resumingRun = anyRunning && legs.legMined;
    executeRef.current = () => {
      if (
        !form.isConnected ||
        (form.reviewBlocked && !resumingRun) ||
        (debouncePending && !resumingRun) ||
        !route ||
        !account ||
        !scope ||
        pinnedChainId === undefined ||
        (isReal && !legs.ready) ||
        feeShort ||
        contractUnaccepted ||
        storageRefused
      ) {
        const prepareError = isReal ? enginePrepareErrorMessage(legs.ready, legs.error) : undefined;
        callbacksRef.current.onError(
          new TransactionRefusedError(prepareError ?? 'The bridge is not ready to send.')
        );
        return;
      }
      if (sentRef.current || unresolvedRef.current) {
        callbacksRef.current.onError(
          unresolvedRef.current
            ? new TransactionRefusedError(
                'The last bridge is still pending. Check it on its card before sending again.'
              )
            : new TransactionRefusedError('The bridge was already sent.', { final: true })
        );
        return;
      }
      // Another Review sent a burn for this swap since its card opened; the chain shows it only once it mines.
      const continued = resume && cctpSwapStore.get(scope, resume.swapTxHash);
      // That burn may still revert, so this doesn't say it was sent.
      const ownBurn = !!continued?.burn && ownBurnsRef.current.includes(continued.burn);
      if (continued && continued.burn !== resume.burn && !ownBurn) {
        callbacksRef.current.onError(
          new TransactionRefusedError(
            'This bridge was sent from another window. Close this and check its card.',
            { final: true }
          )
        );
        return;
      }
      // A convert of the same USDC may still mine; a burn after it would take USDC the wallet held before.
      if (continued?.convert) {
        callbacksRef.current.onError(
          new TransactionRefusedError(
            'The USDC of this bridge was converted from another window. Close this and check your balance.',
            { final: true }
          )
        );
        return;
      }
      if (!resumingRun && route.kind !== reviewedRouteRef.current.kind) {
        callbacksRef.current.onError(
          new TransactionRefusedError(
            'The bridge type changed after Review. Close this and review it again.',
            {
              final: true
            }
          )
        );
        return;
      }
      if (pinnedChainId !== launchedChainIdRef.current) {
        callbacksRef.current.onError(new TransactionRefusedError('The source network changed after Review.'));
        return;
      }
      if (account !== launchedAccountRef.current) {
        callbacksRef.current.onError(new TransactionRefusedError('The wallet account changed after Review.'));
        return;
      }
      if (!resumingRun || !runRouteRef.current) runRouteRef.current = route;
      // Snapshot at Confirm: the form may change or reset before the legs finish.
      const record = {
        account,
        amount: bridgedAmount(amount, runRouteRef.current?.kind),
        from,
        to,
        recipient,
        route: runRouteRef.current
      };
      let sentBundleId: string | undefined;
      const tracker = newTracker({
        context: bridgeEventContext({
          kind: record.route.kind,
          from,
          to,
          token: resume ? 'USDC' : 'USDS',
          amount: usdsToNumber(record.amount)
        }),
        chainId: pinnedChainId,
        mainAction: 'send',
        swapFunction: CCTP_L2_CONVERT_FUNCTION,
        swapTokens: { token_in: 'USDS', token_out: 'USDC' },
        includesSwap: record.route.kind === 'cctp' && !resume,
        isSafe,
        readBundleId: () => sentBundleId
      });
      trackerRef.current = tracker;
      // A prompt this Confirm opened can be signed after a later Confirm: the modal hears from it only while it is current.
      const isCurrent = () => !isReal || legCallbacksRef.current === callbacks;
      const launchId = launchRef.current;
      confirmedLaunchRef.current = launchId;
      // When this Confirm asked to sign the bridge's send, and on which chain; recovery reads that chain early until the page hears back.
      const intentFrom = depositTo ? 'ethereum' : (withdrawalFrom ?? burnFrom);
      let intentAt: number | undefined;
      // A failed bundle whose receipts show no revert: the send may have mined outside them.
      let unexplainedFailure = false;
      const dropIntent = () => {
        if (intentFrom && intentAt !== undefined) clearSendIntent(scope, intentFrom, intentAt);
      };
      // A reload before the wallet answers loses the send: recovery reads this chain early.
      const markIntent = () => {
        if (!intentFrom) return;
        intentAt = Date.now();
        // A burn is read for by its amount only: the account's other CCTP burns aren't this app's.
        markSendIntent(scope, intentFrom, intentAt, burnFrom ? cctpBurnAmount(record.amount) : undefined);
      };
      // Marks the bridge sent, by its card id; a Retry of its own Review then ends and the modal follows this send. After a later Review confirmed, it only blocks that Review's Retry until it settles, unless that Review already sent.
      const markSent = (id?: string) => {
        dropIntent();
        if (confirmedLaunchRef.current > launchId) {
          if (id && !sentRef.current) unresolvedRef.current = id;
          return;
        }
        const first = !sentRef.current;
        sentRef.current = true;
        if (id) unresolvedRef.current = id;
        if (first && !isCurrent()) {
          legs.stop();
          legCallbacksRef.current = callbacks;
          trackerRef.current = tracker;
        }
      };
      const recording = withSourceRecording(() => (isCurrent() ? callbacksRef.current : DETACHED), {
        isSafe,
        // The mock names each leg after its step.
        bridgeFunctionName: depositTo
          ? nativeDepositFunction(depositTo)
          : burnFrom
            ? CCTP_BURN_FUNCTION
            : withdrawalFrom
              ? nativeWithdrawalFunction(withdrawalFrom)
              : 'send',
        onSent: txHash => {
          if (burnFrom) ownBurnsRef.current.push(txHash.toLowerCase());
          pendingBridgeStore.upsert(scope, createPendingBridge({ ...record, txHash, now: Date.now() }));
          tracker.recordBridge(txHash, txHash);
          markSent(txHash);
        },
        onQueued: safeTxHash => {
          // Not unresolved: it waits for co-signers, and a Safe may queue several bridges.
          pendingBridgeStore.upsert(scope, createPendingBridge({ ...record, safeTxHash, now: Date.now() }));
          tracker.recordBridge(safeTxHash);
          markSent();
        },
        onExecuted: (txHash, safeTxHash) => {
          tracker.recordExecuted(txHash);
          markSent();
          if (safeTxHash) {
            // A no-op unless the queued bridge was dismissed: it executed anyway, so it comes back.
            pendingBridgeStore.upsert(scope, createPendingBridge({ ...record, safeTxHash, now: Date.now() }));
            pendingBridgeStore.update(scope, safeTxHash, bridge =>
              applyProgress(bridge, { kind: 'source-executed', txHash }, Date.now())
            );
          } else
            pendingBridgeStore.upsert(scope, createPendingBridge({ ...record, txHash, now: Date.now() }));
        },
        // A bundle has no hash until it mines.
        onBundled: () => {
          const bundleId = `bundle-${crypto.randomUUID()}`;
          const callsId = callsIdRef.current;
          callsIdRef.current = undefined;
          if (burnFrom && callsId) ownBurnsRef.current.push(callsId.toLowerCase());
          pendingBridgeStore.upsert(
            scope,
            createPendingBridge({ ...record, bundleId, callsId, now: Date.now() })
          );
          sentBundleId = bundleId;
          tracker.recordBridge(bundleId);
          markSent(bundleId);
          return bundleId;
        },
        // Its card gets the deposit's hash from the receipt; recovery reads it from the chain when that fails.
        // The hash the wallet reports can be an earlier call. A burn sent apart from its approve is a later receipt.
        onBundleMined: (bundleId, hash, bundleTxHashes) =>
          void (async () => {
            const bridge = pendingBridgeStore.getSnapshot(scope).find(entry => entry.id === bundleId);
            const hashes = [
              ...new Set(
                [hash, ...(bundleTxHashes ?? [])].filter((item): item is string => !!item && item.length > 0)
              )
            ];
            for (const candidate of hashes) {
              try {
                // The source chain's client: Ethereum for a deposit, the L2 for a burn.
                const receipt =
                  bridge && (await sourceClient?.getTransactionReceipt({ hash: candidate as Hex }));
                const deposit = bridge && receipt ? bundleDepositIn(bridge, [receipt]) : undefined;
                if (!deposit) continue;
                pendingBridgeStore.resolveBundle(scope, bundleId, deposit.txHash);
                tracker.recordExecuted(deposit.txHash);
                const found = deposit.txHash.toLowerCase();
                // Untracked when a scan gave its card another deposit like it: recovery gives this one its own card.
                const tracked = pendingBridgeStore
                  .getSnapshot(scope)
                  .some(entry => entry.id.toLowerCase() === found || entry.txHash?.toLowerCase() === found);
                if (tracked) return;
              } catch {
                // This receipt isn't readable yet. A later one may be the send; otherwise recovery reads it.
              }
            }
            void queryClient.invalidateQueries({ queryKey: ['bridge-deposit-recovery', scope] });
          })(),
        // A wallet that broke the bundle up can fail it after the send mined: its card follows that send.
        onBundleSent: (bundleId, receipts) => {
          const bridge = pendingBridgeStore.getSnapshot(scope).find(entry => entry.id === bundleId);
          const sent = bridge ? bundleDepositIn(bridge, receipts) : undefined;
          unexplainedFailure = !sent && receipts.length > 0 && receipts.every(r => r.status === 'success');
          if (!sent) return false;
          pendingBridgeStore.resolveBundle(scope, bundleId, sent.txHash);
          tracker.recordExecuted(sent.txHash);
          // Mined, so no longer unresolved: Retry says it was sent.
          if (unresolvedRef.current === bundleId) unresolvedRef.current = undefined;
          return true;
        },
        // Sped up in the wallet: the tracker reads the hash that will mine.
        onRepriced: (txHash, newTxHash) => {
          if (burnFrom) ownBurnsRef.current.push(newTxHash.toLowerCase());
          pendingBridgeStore.update(scope, txHash, bridge => ({ ...bridge, txHash: newTxHash }));
          tracker.recordRepriced(newTxHash);
        },
        // The funds never left, so Retry may send again; unless the card didn't fail, or the bundle may have sent.
        onFailed: (id, reason) => {
          pendingBridgeStore.update(scope, id, bridge =>
            bridge.bundleId
              ? failBundle(bridge, reason, Date.now())
              : applyProgress(bridge, { kind: 'failed', reason }, Date.now())
          );
          const card = pendingBridgeStore.getSnapshot(scope).find(entry => entry.id === id);
          const failed = !card || card.status === 'failed';
          if (unresolvedRef.current === id && failed && !unexplainedFailure) {
            sentRef.current = false;
            unresolvedRef.current = undefined;
          }
          // A wallet that broke the bundle up may have sent the deposit anyway.
          if (id.startsWith('bundle-'))
            void queryClient.invalidateQueries({ queryKey: ['bridge-deposit-recovery', scope] });
          // Or the burn or withdrawal, with receipts that don't show it: recovery reads its L2 for it, as for a lost signature.
          if (id.startsWith('bundle-') && !depositTo) {
            markIntent();
            void queryClient.invalidateQueries({ queryKey: ['bridge-withdrawal-recovery', scope] });
          }
        }
      });
      const callbacks: TxCallbacks = tracker.wrap({
        ...recording,
        onSuccess: (hash, blockNumber, bundleTxHashes) => {
          unresolvedRef.current = undefined;
          setRunningTo(undefined);
          setRunningBurn(undefined);
          setRunningWithdrawal(undefined);
          // The next bridge's approve depends on what this one spent.
          legs.refetchAllowance();
          if (pinnedChainId !== undefined)
            void queryClient.invalidateQueries({ predicate: readsBalanceOn(pinnedChainId) });
          recording.onSuccess(hash, blockNumber, bundleTxHashes);
        },
        onError: (error, hash) => {
          // Declined: nothing was sent. Any other failure may still have sent it.
          if (isUserRejectedRequestError(error)) dropIntent();
          recording.onError(error, hash);
        }
      });
      if (depositTo) {
        legCallbacksRef.current = callbacks;
        setRunningTo(depositTo);
        markIntent();
        deposit.execute();
      } else if (burnFrom) {
        legCallbacksRef.current = callbacks;
        setRunningBurn(burnFrom);
        markIntent();
        burn.execute();
      } else if (withdrawalFrom) {
        legCallbacksRef.current = callbacks;
        setRunningWithdrawal(withdrawalFrom);
        markIntent();
        withdrawal.execute();
      } else void runMockLegs(sourceActions, () => callbacks);
    };
  });

  const bridgeFee = deposit.maxFee !== undefined ? formatMaxEthFee(deposit.maxFee) : undefined;
  // Gas only; the Arbitrum ticket's ETH is the bridge fee.
  const { data: networkFee } = useNetworkFee({
    calls: legs.calls,
    chainId: pinnedChainId,
    shouldUseBatch: legs.isBatch,
    enabled: isReal && legs.calls.length > 0
  });
  // A withdrawal's fee adds its steps on Ethereum, estimated as on the picker's cards.
  const ethereumSteps = isReal && !!route && destinationGas(route) > 0n;
  const { data: ethFeePerGas } = useFeePerGas(
    ethereumChainId ?? 1,
    ethereumSteps && ethereumChainId !== undefined
  );
  const { data: prices } = usePrices();
  const ethPrice = prices?.ETH?.price === undefined ? undefined : Number(prices.ETH.price);
  const networkFeeText =
    ethereumSteps && route
      ? routeFeeText({ route, sourceFeeWei: networkFee?.feeWei, ethFeePerGas, ethPrice })
      : networkFee?.formatted
        ? `~${networkFee.formatted}`
        : NO_VALUE;
  const routeSources = useMemo(
    () => ({
      cctp: { calls: isCctpBurn || previewBurnFrom ? burn.calls : [], isBatch: burn.isBatch },
      native: {
        calls: isNativeWithdrawal || previewWithdrawalFrom ? withdrawal.calls : [],
        isBatch: withdrawal.isBatch
      }
    }),
    [
      isCctpBurn,
      previewBurnFrom,
      burn.calls,
      burn.isBatch,
      isNativeWithdrawal,
      previewWithdrawalFrom,
      withdrawal.calls,
      withdrawal.isBatch
    ]
  );
  const routeCards = useBridgeRouteCards({
    options: form.routeOptions,
    chainId: pinnedChainId,
    ethereumChainId,
    sources: routeSources
  });
  const { pickRoute } = form;
  // On desktop the options open beside the review (Figma 3964:74437); below, they swap in place.
  const pickerBeside = useBreakpointIndex().bpi >= BP.desktop;
  const [pickerOpen, setPickerOpen] = useState(false);
  const routePicker = useMemo(
    () =>
      routeCards && pickRoute
        ? {
            cards: routeCards,
            onPick: pickRoute,
            ...(pickerBeside && { beside: { open: pickerOpen, onOpenChange: setPickerOpen } })
          }
        : undefined,
    [routeCards, pickRoute, pickerBeside, pickerOpen]
  );
  const aside = useMemo(
    () =>
      route && routePicker?.beside?.open ? (
        <BridgeRoutePicker
          cards={routePicker.cards}
          selected={route.kind}
          onPick={kind => {
            routePicker.onPick(kind);
            setPickerOpen(false);
          }}
          onBack={() => setPickerOpen(false)}
        />
      ) : undefined,
    [route, routePicker]
  );
  // Arbitrum refunds a contract's unused fee to its L2 alias, which a Safe reaches only through Ethereum.
  const aliasedRefund = isSafe && depositTo === 'arbitrum' && !sendsToOther(recipient, account);
  // A Safe's swap is not kept to continue: its safeTxHash can't be confirmed on chain (APP-567).
  const safeQueue = isSafe && isCctpBurn && !legs.isBatch;
  const addresses = useMemo(
    () =>
      account && recipient && sendsToOther(recipient, account) ? { from: account, to: recipient } : undefined,
    [account, recipient]
  );
  // A continued swap sends its USDC (Figma 91).
  const fromToken = resume ? 'USDC' : undefined;
  const shownAmount = bridgedAmount(amount, route?.kind);
  const analytics = useMemo(
    () =>
      route &&
      bridgeTransactionAnalytics(
        bridgeEventContext({
          kind: route.kind,
          from,
          to,
          token: fromToken ?? 'USDS',
          amount: usdsToNumber(shownAmount)
        }),
        'send',
        // eslint-disable-next-line react-hooks/refs -- read when a leg is signed, never during render
        () => trackerRef.current,
        {
          route_selection: form.pickedRoute ? 'manual' : route.fallbackReason ? 'fallback' : 'default',
          fallback_reason: route.fallbackReason,
          eta_minutes: route.etaMinutes
        }
      ),
    [route, from, to, fromToken, shownAmount, form.pickedRoute]
  );
  const transactionContent = useMemo(
    () =>
      route && (
        <BridgeReviewContent
          amount={shownAmount}
          from={from}
          to={to}
          route={route}
          networkFee={networkFeeText}
          bridgeFee={bridgeFee}
          addresses={addresses}
          fromToken={fromToken}
          aliasedRefund={aliasedRefund}
          recipientWarning={claimedByOther}
          contractWallet={contractWallet}
          safeQueue={safeQueue}
          storageNote={storageNote}
          routePicker={routePicker}
        />
      ),
    [
      shownAmount,
      from,
      to,
      route,
      networkFeeText,
      bridgeFee,
      addresses,
      fromToken,
      aliasedRefund,
      claimedByOther,
      contractWallet,
      safeQueue,
      storageNote,
      routePicker
    ]
  );
  const transactionScreenContent = useMemo(
    () => (
      <BridgeTransferHero
        amount={shownAmount}
        from={from}
        to={to}
        addresses={addresses}
        fromToken={fromToken}
        testId="bridge-modal-screen-summary"
      />
    ),
    [shownAmount, from, to, addresses, fromToken]
  );

  const amountLabel = `${formatExactUsds(shownAmount)} USDS`;
  const confirmDisabled =
    !form.isConnected ||
    form.reviewBlocked ||
    debouncePending ||
    (isReal && (!legs.ready || legs.busy)) ||
    feeShort ||
    contractUnaccepted ||
    storageRefused;
  // The mock routes send one leg at a time.
  const bundled = isReal && legs.isBatch;
  const feeText = deposit.maxFee !== undefined ? formatEthCeil(deposit.maxFee) : NO_VALUE;
  const errorMessage = storageRefused
    ? t`Browser storage is unavailable here, so this bridge can only go to your own address. Allow site data, or use another browser, to send it to another address.`
    : feeShort && ethBalance
      ? t`You need at least ${feeText} ETH on Ethereum to pay the Arbitrum bridge fee.`
      : isReal && legs.busy
        ? t`A transaction from your last bridge is still open in your wallet or pending. Wait for it to settle before sending again.`
        : isReal
          ? enginePrepareErrorMessage(legs.ready, legs.error)
          : undefined;

  const launch = useCallback(() => {
    // No chain to guard: an empty guard would let the legs run on any chain.
    if (pinnedChainId === undefined) return;
    launchRef.current += 1;
    trackerRef.current = undefined;
    ownBurnsRef.current = [];
    launchedChainIdRef.current = pinnedChainId;
    reviewedRouteRef.current = { kind: route?.kind, picked: form.pickedRoute };
    launchedAccountRef.current = accountRef.current;
    // A send whose outcome is unknown (a failed receipt wait) may still land: wait until its card reads it mined or settles.
    const launchScope = scopeRef.current;
    const unresolved =
      unresolvedRef.current && launchScope
        ? pendingBridgeStore.getSnapshot(launchScope).find(bridge => bridge.id === unresolvedRef.current)
        : undefined;
    if (unresolved?.status !== 'pending' || unresolved.sourceMinedAt !== undefined) {
      unresolvedRef.current = undefined;
      sentRef.current = false;
    }
    const title = resume ? t`Continue USDS bridge` : t`Review USDS bridge`;
    // Each Review asks again; its content follows once the modal is open.
    setContractAccepted(false);
    setPickerOpen(false);
    setStorageWritable(isStorageWritable());
    setReviewing(true);
    launchModal({
      title,
      transactionTitle: t`Confirm`,
      toast: {
        loading: t`Bridging ${amountLabel}`,
        success: t`Bridge initiated!`,
        error: t`Bridge failed`
      },
      transactionContent,
      transactionScreenContent,
      steps,
      confirmLabel: t`Confirm`,
      confirmDisabled: confirmDisabled || needsContractAccept,
      bundled,
      errorMessage,
      onConfirm: () => executeRef.current(),
      onSuccess,
      sessionId,
      analytics,
      // USDS is $1-pegged; same valuation as Convert (enhanced screening, APP-517).
      usdValue: usdsToNumber(amount),
      // The legs are built for the source network, so leaving it guards the flow.
      supportedChainIds: [pinnedChainId],
      chainGuardReason: 'launch-chain'
    });
    const fallback = route && routeFallbackNotice(route);
    if (fallback) notifyRouteFallback(fallback);
  }, [
    launchModal,
    amountLabel,
    transactionContent,
    transactionScreenContent,
    steps,
    confirmDisabled,
    needsContractAccept,
    bundled,
    errorMessage,
    onSuccess,
    sessionId,
    amount,
    pinnedChainId,
    resume,
    route,
    form.pickedRoute,
    analytics
  ]);

  useEffect(() => {
    if (!isModalOpen || txStatus !== TxStatus.IDLE) return;
    updateModalContent(sessionId, {
      transactionContent,
      transactionScreenContent,
      aside,
      confirmDisabled,
      bundled,
      errorMessage,
      steps,
      ...(analytics && { analytics })
    });
  }, [
    isModalOpen,
    txStatus,
    sessionId,
    updateModalContent,
    transactionContent,
    transactionScreenContent,
    aside,
    confirmDisabled,
    bundled,
    errorMessage,
    steps,
    analytics
  ]);

  return { launch, locked, restore };
}
