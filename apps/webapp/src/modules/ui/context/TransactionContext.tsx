import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  ReactNode
} from 'react';
import { TxStatus } from '@/modules/ui/lib/txStatus';
import { InProgress, Cancel, Refresh } from '@/modules/icons';
import { isStalledStep, toError, type TxMutateVariables } from '@/hooks';
import { getTransactionLink } from '@/utils';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import { toast, toastWithClose } from '@/components/ui/use-toast';
import { MinimizedTransactionToast } from '@/modules/ui/components/MinimizedTransactionToast';
import { TransactionNoticeToast } from '@/modules/ui/components/TransactionNoticeToast';
import { TransactionSuccessToast } from '@/modules/ui/components/TransactionSuccessToast';
import { useIsSafeApp, useIsSafeWallet, useIsBatchSupported } from '@/hooks';
import { useChainId, useConnection, useChains } from 'wagmi';
import { chainSwitchTarget } from '@/lib/chainAvailability';
import { refreshHistoryAfterTx } from '@/lib/historyRefresh';
import { queryClient } from '@/lib/queryClient';
import { useNetworkSwitch } from '@/modules/ui/context/NetworkSwitchContext';
import { TransactionModal } from '@/modules/ui/components/TransactionModal';
import { useAppAnalytics } from '@/modules/analytics/hooks/useAppAnalytics';
import type { NetworkSwitchSource } from '@/modules/analytics/constants';
import { useAnalyticsFlow } from '@/modules/analytics/context/AnalyticsFlowContext';
import { reportError } from '@/modules/sentry/reportError';
import {
  TransactionRefusedError,
  TransactionRevertedError,
  unconfirmedReason
} from '@/hooks/shared/useTransactionOutcome';
import { TransactionOutcomeUnknownError } from '@/hooks/shared/useSendBatchTransactionFlow';
import { isInsufficientFunds } from '@/hooks/shared/isInsufficientFunds';
import { classifyTransactionError } from '@/modules/analytics/lib/classifyTransactionError';
import { isUnauthorizedRequestError } from '@/modules/utils/isUnauthorizedRequestError';
import { isUnreadWalletSend } from '@/modules/utils/isUnreadWalletSend';
import { isUserRejectedRequestError } from '@/modules/utils/isUserRejectedRequestError';
import { revertMessage, revertReport } from '@/lib/revertMessages';
import type {
  TransactionAnalytics,
  TransactionConfig,
  TransactionEntry,
  TxCallbacks,
  TransactionContextValue
} from './transactionContract';
import {
  allowAllGate,
  allowAllPreflight,
  type GateControls,
  type GatePhase,
  type GateStatusCopy,
  type GateTrigger,
  type PreflightHook,
  type PreTransactionGate,
  type TransactionPreflight
} from './preTransactionGate';
import type {
  SendRefusal,
  SendUnconfirmed,
  TransactionStep
} from '@/modules/ui/components/transactionStepsModel';
import { encodeCalls, isTailOf, type EncodedCall } from '@/modules/ui/lib/callIntent';

// Stable id for the single "transaction running in the background" toast, so repeated
// updates (and StrictMode's double-invoke) replace it rather than stacking.
const MINIMIZED_TOAST_ID = 'transaction-minimized';
// The confirmed-transaction toast the modal hands off to on its way out.
const SUCCESS_TOAST_ID = 'transaction-success';
const ABANDONED_TOAST_ID = 'transaction-abandoned';
const PENDING_BLOCK_TOAST_ID = 'transaction-pending-block';

// The dapp cannot dismiss a wallet's signature prompt — abandoning a session
// only stops the app from listening. Tell the user to finish the job wallet-side.
function notifyRequestAbandoned() {
  toastWithClose(
    () => (
      <TransactionNoticeToast
        icon={<Cancel />}
        title={<Trans>Transaction request discarded</Trans>}
        description={<Trans>If your wallet still shows the request, reject it there.</Trans>}
      />
    ),
    { id: ABANDONED_TOAST_ID, duration: 8000 }
  );
}

// The signature-phase counterpart: what may still be sitting in the wallet is
// the terms sign request, not a transaction — say so, or the copy reads as if
// a transaction was about to move funds.
function notifySignatureRequestAbandoned() {
  toastWithClose(
    () => (
      <TransactionNoticeToast
        icon={<Cancel />}
        title={<Trans>Signature request discarded</Trans>}
        description={<Trans>If your wallet still shows the request, reject it there.</Trans>}
      />
    ),
    { id: ABANDONED_TOAST_ID, duration: 8000 }
  );
}

// The wallet moved to another network after a write was attempted, so the
// session was ended for it (see the chain-change close below). The
// network-change toast already names the new chain; this one says what
// happened to the transaction they were looking at.
function notifyClosedOnChainChange() {
  toastWithClose(
    () => (
      <TransactionNoticeToast
        icon={<Cancel />}
        title={<Trans>Transaction closed</Trans>}
        description={
          <Trans>Your wallet switched networks. Start again on the network you want to use.</Trans>
        }
      />
    ),
    { id: ABANDONED_TOAST_ID, duration: 8000 }
  );
}

// A gate verdict (screening, terms signature) resolved after the wallet moved
// to another chain the flow supports, so the click's action was refused and
// the first screen re-derived for the new chain. The chain guard is silent
// there (the chain is fine), so this is the only thing that says why the click
// went nowhere.
function notifyReviewAgainOnChainChange() {
  toastWithClose(
    () => (
      <TransactionNoticeToast
        icon={<Cancel />}
        title={<Trans>Network changed</Trans>}
        description={
          <Trans>Your wallet switched networks while confirming. Review the details and confirm again.</Trans>
        }
      />
    ),
    { id: ABANDONED_TOAST_ID, duration: 8000 }
  );
}

// Why a deferred dispatch (a gate verdict, Retry) was refused: the flow's calls
// or its own confirm gating no longer match what the user confirmed (a quote
// moved while the review was frozen), or the wallet moved to another account
// (what the user reviewed belonged to the confirming one) or disconnected.
const DISPATCH_REFUSAL_COPY = {
  calls: () => ({
    icon: <Refresh />,
    title: <Trans>Transaction details changed</Trans>,
    description: <Trans>The details changed while you were confirming. Review them and confirm again.</Trans>,
    closedDescription: (
      <Trans>The details changed while you were confirming. Start again to see the current details.</Trans>
    )
  }),
  account: () => ({
    icon: <Refresh />,
    title: <Trans>Account changed</Trans>,
    description: (
      <Trans>Your wallet switched accounts while confirming. Review the details and confirm again.</Trans>
    ),
    closedDescription: (
      <Trans>Your wallet switched accounts. Start again from the account you want to use.</Trans>
    )
  }),
  disconnect: () => ({
    icon: <Cancel />,
    title: <Trans>Wallet disconnected</Trans>,
    description: <Trans>Your wallet disconnected while confirming. Reconnect and confirm again.</Trans>,
    closedDescription: <Trans>Your wallet disconnected. Reconnect and start again.</Trans>
  })
};

// `closed`: the modal closed instead of returning to the review (a skipReview
// flow, or after a step of the session mined).
function notifyDispatchRefused(reason: keyof typeof DISPATCH_REFUSAL_COPY, closed: boolean) {
  toastWithClose(
    () => {
      const copy = DISPATCH_REFUSAL_COPY[reason]();
      return closed ? (
        <TransactionNoticeToast
          icon={<Cancel />}
          title={<Trans>Transaction closed</Trans>}
          description={copy.closedDescription}
        />
      ) : (
        <TransactionNoticeToast icon={copy.icon} title={copy.title} description={copy.description} />
      );
    },
    { id: ABANDONED_TOAST_ID, duration: 8000 }
  );
}

function shouldCaptureTransactionError(error: Error): boolean {
  return !isUserRejectedRequestError(error);
}

// Whether the wallet's chain is outside a flow's declared set (APP-528). An
// empty set is a chain-agnostic flow and never trips the guard.
function offSupportedChains(supportedChainIds: readonly number[], chainId: number): boolean {
  return supportedChainIds.length > 0 && !supportedChainIds.includes(chainId);
}

// The transaction-orchestration contract is frozen in ./transactionContract.
// Re-exported here so existing import sites keep working.
const TransactionContext = createContext<TransactionContextValue | null>(null);

// Internal: the DOM node on the modal's entry screen where an editable flow's
// `backgroundContent` portals its visible inputs. This lets the in-flight hook
// host live OUTSIDE the dialog (so it survives minimize) while its inputs still
// display inside it. Null when no entry screen is mounted (e.g. minimized) — the
// host then renders its inputs inline in the hidden background instead.
const EntrySlotContext = createContext<HTMLElement | null>(null);

/** The dialog entry slot to portal editable inputs into, or null when absent. */
export function useEntrySlot() {
  return useContext(EntrySlotContext);
}

// The injected screening preflight hook (see `usePreflight` on the
// provider), shared with flows whose OWN surface fires the transaction.
const PreflightHookContext = createContext<PreflightHook>(allowAllPreflight);

/**
 * The screening preflight (standard, or enhanced at $250k+) for a surface that fires the
 * transaction itself — a `skipReview` flow's page-side Confirm (the stake
 * takeovers). The modal's first screen normally runs this check, warms the
 * verdict and holds its CTA; with no first screen the takeover has to: pass
 * the live USD notional and whether the flow's own gating would let the user
 * proceed, and hold the Confirm the same way the modal does (pending →
 * loading, blocked → disabled with the message shown). The gate still
 * enforces the verdict at fire time through the same query cache; this is
 * the user-facing half.
 */
export function useTransactionPreflight({
  usdValue,
  actionable
}: {
  usdValue: number | undefined;
  actionable: boolean;
}): TransactionPreflight {
  const usePreflight = useContext(PreflightHookContext);
  return usePreflight({ usdValue, active: true, actionable });
}

/** The modal's render inputs, retained across its exit animation. */
type TransactionModalView = {
  config: TransactionConfig;
  txStatus: TxStatus;
  currentStep: number;
  /** A step of this session has mined — see `hasMinedStep` in the provider. */
  hasMinedStep: boolean;
  /** The ERROR on screen is a wallet Reject — the modal words it as declined, not rolled back. */
  userRejected: boolean;
  /** The ERROR on screen is a send that never went out, or that the wallet never reported sending. */
  refusal: SendRefusal | null;
  /** The ERROR on screen is a send that went out with an outcome the app can't read: it may still mine. */
  unconfirmed: SendUnconfirmed | null;
  /** The ERROR on screen is a bundle the wallet stopped reporting on: it may have executed. */
  outcomeUnknown: boolean;
  /** The ERROR on screen is a contract revert: why, in user-facing copy (see lib/revertMessages). */
  failureReason: string | undefined;
  /** Gate-mounted off-chain steps rendered ahead of the config's own list (APP-501). */
  preludeSteps: TransactionStep[] | null;
  /** Gate-owned status copy override active when the session ended (APP-501). */
  gateCopy: GateStatusCopy | null;
};

/**
 * How long the modal is kept mounted after being told to close, so its exit
 * animation can play. Matches the dismissal in `components/ui/dialog.tsx`
 * (and the bottom sheet's, which is the same 300ms).
 */
import { MODAL_EXIT_MS } from '@/modules/ui/animation/constants';

export function TransactionProvider({
  children,
  // The pre-transaction gate (see ./preTransactionGate). Injectable so tests
  // can exercise the deny/async paths; the app mounts the allow-all stub until
  // the signature verdict lands (APP-501).
  gate = allowAllGate,
  // The screening preflight (standard, or enhanced at $250k+), a HOOK called unconditionally
  // every render — its identity must be stable for the life of the provider
  // (the app passes a module-level hook; tests pass stable fakes).
  usePreflight = allowAllPreflight
}: {
  children: ReactNode;
  gate?: PreTransactionGate;
  usePreflight?: PreflightHook;
}) {
  // Warm the EIP-5792 capability probe from the provider, which is mounted for the whole
  // session, so it runs on connect rather than the first time a flow needs the answer.
  // A multi-call flow genuinely has to know whether the wallet can bundle before it can
  // pick a route, and paying for that wallet round trip at modal-open time is what makes
  // a Confirm button sit disabled while nothing visible is happening. Result is shared —
  // this is the same react-query key every `useIsBatchSupported` caller reads.
  useIsBatchSupported();

  const [open, setOpen] = useState(false);
  // Minimized = modal hidden but the transaction keeps running. Distinct from
  // closed (which tears the transaction down); see minimize()/restore() below.
  const [minimized, setMinimized] = useState(false);
  // Ref twin of `minimized`, written in the same callbacks that set the state,
  // so closeOnNavigation (called from a route effect) reads the live value.
  const minimizedRef = useRef(false);
  // Where the session was launched (window.location — the provider sits above
  // the router). A route change closes an idle session, but never one the
  // destination page itself just opened: a page that launches on mount does so
  // in a child effect, i.e. AFTER the router committed the new location and
  // BEFORE the shell's route effect asks us to close.
  const launchPathnameRef = useRef<string | null>(null);
  // The entry-screen portal target, registered by the modal (see EntrySlotContext).
  const [entrySlotEl, setEntrySlotEl] = useState<HTMLElement | null>(null);
  // Bumped on every launch and used as the modal + host `key`, so each launch gets a
  // FRESH mount (screen back to entry, inputs cleared). Minimize keeps the session
  // mounted across the hidden window, so this is the only thing that resets it — a
  // changing key, per the React guidance on resetting all state.
  const [launchCount, setLaunchCount] = useState(0);
  const [txStatus, setTxStatus] = useState<TxStatus>(TxStatus.IDLE);
  const [currentStep, setCurrentStep] = useState(0);
  // An on-chain step of this session has mined: the engine's paused run is the
  // only memory of it, so a failure must resume, not reopen the inputs — the
  // modal withholds Back (APP-448). Unlike `currentStep`, ignores the gate's
  // off-chain prelude.
  const [hasMinedStep, setHasMinedStep] = useState(false);
  const hasMinedStepRef = useRef(false);
  // Prelude rows a Retry after a mined step newly put ahead of the failed write
  // (see handleRetry). That write's onMutate moves the stepper past them; a
  // refusal in its place does the same in onError.
  const preludeAddedOnRetryRef = useRef(0);
  const markMinedStep = useCallback(() => {
    setHasMinedStep(true);
    hasMinedStepRef.current = true;
  }, []);
  // Written on every engine ERROR (true/false) and cleared on launch, close,
  // Back and every gate status, so it is always fresh for the failure the
  // modal is showing; never read outside ERROR.
  const [userRejected, setUserRejected] = useState(false);
  // Same lifecycle: written on every ERROR, so a stale reason never outlives its failure.
  const [failureReason, setFailureReason] = useState<string | undefined>(undefined);
  // Written with it: the ERROR is a send that never went out, or that the wallet never reported sending.
  const [refusal, setRefusal] = useState<SendRefusal | null>(null);
  // Written with it: the ERROR ends a send whose outcome can't be read.
  const [unconfirmed, setUnconfirmed] = useState<SendUnconfirmed | null>(null);
  // Written with it: the ERROR is a bundle the wallet lost track of.
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const clearFailure = useCallback(() => {
    setUserRejected(false);
    setRefusal(null);
    setUnconfirmed(null);
    setOutcomeUnknown(false);
    setFailureReason(undefined);
  }, []);
  // Off-chain prelude steps the gate mounted for this session (the terms
  // signature step, APP-501). State for rendering, ref for synchronous reads
  // in the close snapshot. Reset on every launch and close — a prelude belongs
  // to the session (and the attempt) that inserted it.
  const [preludeSteps, setPreludeSteps] = useState<TransactionStep[] | null>(null);
  const preludeStepsRef = useRef<TransactionStep[] | null>(null);
  // Gate-owned status copy (see GateStatusCopy): replaces the flow's status
  // message/subtitle while a gate status is driving the modal. Replaced on
  // every setGateStatus call, cleared on launch/close.
  const [gateCopy, setGateCopy] = useState<GateStatusCopy | null>(null);
  const gateCopyRef = useRef<GateStatusCopy | null>(null);
  // Config is state so updateModalContent re-renders the modal; ref mirrors it for callback reads.
  const [activeConfig, setActiveConfig] = useState<TransactionConfig | null>(null);
  const configRef = useRef<TransactionConfig | null>(null);
  // Everything the modal draws arrives as props, so this snapshot of them is
  // enough to keep it on screen, unchanged, while it animates away.
  //
  // It exists because `activeConfig` gates the whole modal subtree and
  // handleClose clears it synchronously: the modal was being unmounted in the
  // same tick it was told to close, so its exit animation never ran and it
  // simply vanished. Holding the last rendered props for the length of that
  // animation lets Radix play the exit. The teardown itself is untouched —
  // this deliberately does not defer any of it.
  const [exitingView, setExitingView] = useState<TransactionModalView | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  // Session generation: advanced by launch() and handleClose(), so engine
  // callbacks are bound to the session that rendered them (state) and can spot
  // that it has since ended (ref). An in-flight write outlives its host — the
  // wallet can accept in the same instant the user dismisses the modal — and
  // without this check the orphaned engine's onStart stamped LOADING onto the
  // torn-down provider (no modal left to restore), bricking every later
  // launch() on the in-progress guard until a reload; after an
  // abandon-then-relaunch it would corrupt the NEW session instead.
  const [sessionGen, setSessionGen] = useState(0);
  const sessionGenRef = useRef(0);
  // The generation of the write currently in flight, latched at onMutate.
  //
  // The closure check above only sheds a stale callback when the engine is
  // still HOLDING an old render's closure — true for flows hosted in
  // `backgroundContent` (savings, stUSDS, rewards, vault, claim, upgrade,
  // pendle supply/withdraw): close unmounts the host and freezes its closures
  // at the pre-bump generation. The review-first flows (convert, pendle
  // redeem, the stake takeovers) keep their engine host mounted on the page,
  // so it re-renders after teardown and react-query hands the LIVE mutation
  // the newest options (MutationObserver.setOptions pushes into a pending
  // Mutation, and useWriteContractFlow's receipt effect closes over the
  // current render) — a late callback from an abandoned write would arrive
  // carrying the CURRENT generation and sail through.
  //
  // onMutate is the one callback that always fires synchronously from the
  // user's confirm, so the generation it records is the session that actually
  // started the write, whatever the host's mount state. The settle callbacks
  // check that instead of trusting their own closure. Null until the first
  // write of the page's life, where it falls back to the closure check alone.
  const writeGenRef = useRef<number | null>(null);
  // Hash of the write this session is tracking, latched at onStart, so a
  // settle carrying a DIFFERENT hash is recognisable as another transaction's.
  const writeHashRef = useRef<string | undefined>(undefined);
  // How far the current attempt's write got: 'none' until a write reaches the
  // wallet (onMutate), 'inWallet' while it waits there, 'sent' once the wallet
  // accepted it (onStart). Reset at launch and on Retry, so it answers for the
  // attempt that failed, not for an earlier step. Not the hash an engine
  // passes to onError: a sequential engine can hand back the PREVIOUS step's
  // hash there (its mutation callback closes over the last settled data).
  const writeStageRef = useRef<'none' | 'inWallet' | 'sent'>('none');
  // Mirrors txStatus for reads inside callbacks (avoids setState-inside-updater impurity).
  const txStatusRef = useRef<TxStatus>(TxStatus.IDLE);
  // In-flight gate latch: the generation whose verdict is currently pending,
  // null when idle. While set (for the live session), further gated calls are
  // ignored — nothing else stops a second click from starting a parallel gate
  // run, and two allows would mean two onConfirms. Practically shadowed by the
  // Confirm button unmounting on the first click, but this is legal gating, so
  // the invariant doesn't ride on the UI.
  const gateInFlightRef = useRef<number | null>(null);
  // Which gate phase currently owns an INITIALIZED status (null = the engine
  // does, via onMutate). handleClose and launch read it to tell an abandoned
  // WALLET TRANSACTION (cancelled analytics + the discarded-request toast)
  // from an abandoned gate phase, where no transaction ever started: the
  // screening phase tears down silently, the signature phase emits the
  // terms-signature-declined event and its own toast. 'signed' is the gap after
  // the gate let a signature's flow through and before the engine's onMutate:
  // the status is still the gate's, but no sign request is left to abandon and
  // nothing is in the wallet. Cleared by onMutate (the engine taking over), by
  // the gate driving 'error'/'idle', by a refused send, and on launch/close.
  const gatePhaseRef = useRef<GatePhase | 'signed' | null>(null);
  // Latest on-chain hash, for the minimized toast's shortened-hash subtitle.
  const txHashRef = useRef<string | undefined>(undefined);
  // flow_id latched at launch so this session's review/started/completed events
  // stay joined even if navigation rotates the live flow id mid-transaction.
  const flowIdRef = useRef<string | undefined>(undefined);
  // The step `stepOf` last reported, the one an attempt that ends failed on.
  const lastStepActionRef = useRef<string | undefined>(undefined);
  // The calls the user confirmed, encoded, captured at the click (see
  // `getNextCalls` in the contract). Undefined when the flow doesn't report
  // its calls; null when they couldn't be encoded, which fails closed.
  const confirmedCallsRef = useRef<EncodedCall[] | null | undefined>(undefined);
  // The account that confirmed, captured with the calls: calldata that never
  // names the sender (a bare claim, a position addressed by index) encodes the
  // same for every account, so the calls alone can't tell who signs.
  const confirmedAddressRef = useRef<string | undefined>(undefined);

  const chainId = useChainId();
  const { address, chainId: connectedChainId } = useConnection();
  const chains = useChains();

  // The chain the guard below judges: the wallet's OWN, not wagmi's.
  //
  // `useChainId()` reads `config.state.chainId`, which wagmi refuses to move
  // onto a chain the app doesn't configure — park a wallet on one and it keeps
  // reporting the last configured chain. The guard would then see a supported
  // chain and stay silent while the wallet is somewhere else entirely, which is
  // exactly the calldata-on-the-wrong-chain case it exists to stop. That hole
  // used to be unreachable because a blocking dialog covered the app; it isn't
  // any more, so the guard has to read the truth. Falls back to the config
  // chain when disconnected, where there is no wallet chain to speak of.
  const guardChainId = connectedChainId ?? chainId;

  // Fire-time read for the gate's chain check (see runGated): a verdict that
  // resolves after a wallet chain switch must see the wallet's CURRENT chain,
  // not the one captured when the click happened.
  const chainIdRef = useRef(guardChainId);
  useEffect(() => {
    chainIdRef.current = guardChainId;
  }, [guardChainId]);
  // Fire-time read of the account, for the same reason (see runGated).
  // A layout effect, so a verdict resolving right after a switch commits
  // never reads the previous account.
  const addressRef = useRef(address);
  useLayoutEffect(() => {
    addressRef.current = address;
  }, [address]);
  // The chain the live session's write belongs to: latched at launch, adopted
  // while the session is still at IDLE (see the chain-change close below).
  const sessionChainRef = useRef(guardChainId);
  const {
    handleSwitchChain,
    isSwitchPending: switchPending,
    switchVariables,
    canSwitchChain,
    pendingSwitch
  } = useNetworkSwitch();
  const isSafeWallet = useIsSafeWallet();
  const isSafeApp = useIsSafeApp();

  // Enhanced screening for $250k+ transactions (APP-517): warmed as soon as
  // the live USD value crosses the threshold WHILE the flow's own gating
  // would let the user proceed, so the verdict is usually in by the time
  // they reach the screen whose Confirm fires the transaction — but a user
  // merely playing with the input (over balance, quote pending, claim set
  // unresolved) never triggers a call. The modal renders the blocked message
  // above the CTAs and gates the transaction-firing buttons on the result;
  // the gate enforces the same verdict at Confirm through the shared query
  // cache. `active` stays true while minimized — the session is alive, just
  // hidden.
  //
  // `actionable` reads the flow's OWN confirm gating from the live config —
  // never the preflight's hold (that lives in the modal's props, not the
  // config), so there is no feedback loop. An entry flow may expose a second
  // CTA; either being enabled means the user can proceed.
  // A wallet outside the flow's supported set (APP-528, below) can't proceed
  // either, so no screening call is spent on a transaction that cannot fire.
  const preflightEntry = activeConfig?.entry;
  const actionable =
    !(activeConfig && offSupportedChains(activeConfig.supportedChainIds, guardChainId)) &&
    (preflightEntry
      ? !preflightEntry.confirmDisabled ||
        (!!activeConfig?.onSecondaryConfirm && !preflightEntry.secondaryConfirmDisabled)
      : !activeConfig?.confirmDisabled);
  const preflight = usePreflight({
    usdValue: activeConfig?.usdValue,
    active: open && !!activeConfig,
    actionable
  });
  const {
    trackWidgetReviewViewed,
    trackTransactionStarted,
    trackTransactionCompleted,
    trackTermsSignatureDeclined
  } = useAppAnalytics();
  const { startNewFlow, getFlowId } = useAnalyticsFlow();

  // One decline event per occurrence, attributed to the gated config (which
  // the gate itself never sees). Both decline paths funnel here: the wallet
  // rejection (via the gate's reportSignatureRejected control) and the
  // abandonment (handleClose / launch below).
  const emitTermsSignatureDeclined = useCallback(
    (method: 'wallet_rejected' | 'abandoned') => {
      const analytics = configRef.current?.analytics;
      trackTermsSignatureDeclined({
        method,
        chainId,
        widgetName: analytics?.widgetName,
        flow: analytics?.flow,
        action: analytics?.action,
        flowId: flowIdRef.current
      });
    },
    [chainId, trackTermsSignatureDeclined]
  );

  // A user-initiated close (or relaunch) found the modal at INITIALIZED. What
  // that abandons depends on who owns the status (see gatePhaseRef): the
  // engine's wallet transaction, the gate's pending sign request, or the
  // gate's screening call — which has nothing in the wallet and nothing in
  // the funnel, so it tears down silently. Only the engine case is a
  // cancelled TRANSACTION: the gate phases run before onMutate, so no
  // app_widget_flow_started has fired and a cancelled completion here would
  // pair with nothing.
  const failedStepData = useCallback(
    (analytics: TransactionAnalytics) => ({
      ...analytics.completedData?.(),
      ...(lastStepActionRef.current && { failed_action: lastStepActionRef.current })
    }),
    []
  );

  const handleInitializedAbandon = useCallback(() => {
    if (gatePhaseRef.current === 'screening') return;
    // Signed, with nothing in the wallet yet: no decline and no cancelled
    // transaction to report, but the next launch is a new attempt.
    if (gatePhaseRef.current === 'signed') {
      startNewFlow();
      return;
    }
    if (gatePhaseRef.current === 'signature') {
      emitTermsSignatureDeclined('abandoned');
      startNewFlow();
      notifySignatureRequestAbandoned();
      return;
    }
    const analytics = configRef.current?.analytics;
    if (analytics) {
      trackTransactionCompleted({
        widgetName: analytics.widgetName,
        chainId,
        txStatus: 'cancelled',
        action: analytics.action,
        flow: analytics.flow,
        data: { ...analytics.data, ...failedStepData(analytics) },
        flowId: flowIdRef.current
      });
      startNewFlow();
    }
    notifyRequestAbandoned();
  }, [chainId, trackTransactionCompleted, startNewFlow, emitTermsSignatureDeclined, failedStepData]);

  const launch = useCallback(
    (config: TransactionConfig) => {
      // One BROADCAST transaction at a time: it's on-chain and will resolve, so
      // don't start a new session — bring the pending modal back into view and
      // say why. Launching here would remount the host and strand the running tx.
      // The configRef check is self-healing defense: LOADING with no live
      // session has nothing to restore, so fall through to a fresh launch
      // instead of blocking forever.
      // A sequence waiting on its next wallet prompt after a mined step is in progress too.
      const inProgress =
        txStatusRef.current === TxStatus.LOADING ||
        (txStatusRef.current === TxStatus.INITIALIZED && hasMinedStepRef.current);
      if (inProgress && configRef.current) {
        minimizedRef.current = false;
        setMinimized(false);
        toastWithClose(
          () => (
            <TransactionNoticeToast
              icon={<InProgress />}
              title={<Trans>Transaction in progress</Trans>}
              description={<Trans>It needs to finish before you can start a new one.</Trans>}
            />
          ),
          { id: PENDING_BLOCK_TOAST_ID, duration: 8000 }
        );
        return;
      }

      // A session still at INITIALIZED has nothing on-chain — starting a new
      // flow abandons it (what exactly it abandons depends on who owns the
      // status; see handleInitializedAbandon) and falls through to a fresh
      // launch, which resets all session state and remounts the hosts.
      if (txStatusRef.current === TxStatus.INITIALIZED) {
        handleInitializedAbandon();
      }

      sessionGenRef.current += 1;
      setSessionGen(sessionGenRef.current);
      // Latch this session's flow id (after any abandon rotation above).
      flowIdRef.current = getFlowId();
      lastStepActionRef.current = undefined;
      configRef.current = config;
      activeSessionRef.current = config.sessionId ?? null;
      setActiveSessionId(config.sessionId ?? null);
      launchPathnameRef.current = window.location.pathname;
      sessionChainRef.current = chainIdRef.current;
      minimizedRef.current = false;
      setActiveConfig(config);
      setTxStatus(TxStatus.IDLE);
      txStatusRef.current = TxStatus.IDLE;
      txHashRef.current = undefined;
      writeStageRef.current = 'none';
      setCurrentStep(0);
      setHasMinedStep(false);
      hasMinedStepRef.current = false;
      preludeStepsRef.current = null;
      setPreludeSteps(null);
      gateCopyRef.current = null;
      setGateCopy(null);
      gateInFlightRef.current = null;
      gatePhaseRef.current = null;
      confirmedCallsRef.current = undefined;
      confirmedAddressRef.current = undefined;
      clearFailure();
      setMinimized(false);
      setLaunchCount(c => c + 1);
      setOpen(true);

      // Review-first flows open on the review screen, so launch IS the review
      // view — and so is a `skipReview` launch, whose review lived on the
      // flow's own surface and whose Confirm is what launched this. Entry-first
      // flows open on the editable entry — their review event (if the flow has
      // a review stage at all) fires at the entry→review transition instead
      // (onReviewStage below), and entry-only flows (claims, upgrade) emit
      // none, matching the legacy widgets. A `reviewViewedPending` launch
      // defers it to updateModalContent.
      if (config.analytics && !config.entry && !config.reviewViewedPending) {
        trackWidgetReviewViewed({
          widgetName: config.analytics.widgetName,
          chainId,
          flow: config.analytics.flow,
          action: config.analytics.action,
          data: config.analytics.data,
          flowId: flowIdRef.current
        });
      }
    },
    [chainId, trackWidgetReviewViewed, handleInitializedAbandon, getFlowId, clearFailure]
  );

  // Entry→review transition of a three-screen flow. Read off the config ref:
  // the editable body live-merges its analytics while the user edits, so the
  // ref holds the blob matching what the review is about to show.
  const handleReviewStage = useCallback(() => {
    const analytics = configRef.current?.analytics;
    if (analytics) {
      trackWidgetReviewViewed({
        widgetName: analytics.widgetName,
        chainId,
        flow: analytics.flow,
        action: analytics.action,
        data: analytics.data,
        flowId: flowIdRef.current
      });
    }
  }, [chainId, trackWidgetReviewViewed]);
  // Read through a ref so updateModalContent stays stable: consumers push
  // from effects that depend on it.
  const handleReviewStageRef = useRef(handleReviewStage);
  useLayoutEffect(() => {
    handleReviewStageRef.current = handleReviewStage;
  }, [handleReviewStage]);

  const updateModalContent = useCallback<TransactionContextValue['updateModalContent']>(
    (sessionId, partial) => {
      if (sessionId !== activeSessionRef.current) return;
      const prev = configRef.current;
      if (!prev) return;
      const { entry: entryPatch, ...rest } = partial;
      const next = { ...prev, ...rest };
      // Merge the entry partial so an in-modal body can flip confirmDisabled /
      // refresh its rows WITHOUT re-pushing `content` (which would remount it).
      // A patch only ever arrives after launch seeded `entry`, so the merge is
      // a complete TransactionEntry.
      if (entryPatch) {
        next.entry = { ...(prev.entry ?? {}), ...entryPatch } as TransactionEntry;
      }
      // The ref is assigned synchronously (not inside the setState updater): a
      // two-action entry pushes the clicked mode's steps/analytics and executes
      // in the same click, and the engine's onMutate — which also fires
      // synchronously — reads analytics off this ref.
      configRef.current = next;
      setActiveConfig(next);
      if (prev.reviewViewedPending && !next.reviewViewedPending && !next.entry) {
        handleReviewStageRef.current();
      }
    },
    []
  );

  const resetTransactionProgress = useCallback(() => {
    setCurrentStep(0);
  }, []);

  // Back returns to an editable first screen, so the status returns to IDLE
  // with it — the entry body's pushes freeze at any other status, which left
  // the review showing the rejected values (APP-448).
  const handleBack = useCallback(() => {
    setCurrentStep(0);
    setTxStatus(TxStatus.IDLE);
    txStatusRef.current = TxStatus.IDLE;
    clearFailure();
  }, [clearFailure]);

  const handleClose = useCallback(() => {
    // Closing at INITIALIZED abandons the pending request — whose semantics
    // depend on who owns the status (see handleInitializedAbandon). Read the
    // status from the ref, not the render's closure: a click queued in the
    // same tick as the transition would otherwise see stale state, and the
    // gate hands the status back to IDLE synchronously right before a
    // deny-and-close, which must be visible here.
    if (txStatusRef.current === TxStatus.INITIALIZED) {
      handleInitializedAbandon();
    }

    // Snapshot what is on screen before tearing it down, so the modal can
    // finish leaving (see exitingView). Dropped once the animation is over, or
    // immediately superseded if a new transaction launches inside that window.
    if (configRef.current) {
      setExitingView({
        config: configRef.current,
        txStatus: txStatusRef.current,
        currentStep,
        hasMinedStep,
        userRejected,
        refusal,
        unconfirmed,
        outcomeUnknown,
        failureReason,
        preludeSteps: preludeStepsRef.current,
        gateCopy: gateCopyRef.current
      });
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      exitTimerRef.current = setTimeout(() => setExitingView(null), MODAL_EXIT_MS);
    }

    // End the session generation FIRST: an engine the wallet already answered
    // may fire callbacks right after this teardown, and they must see
    // themselves as stale (see sessionGen above).
    sessionGenRef.current += 1;
    setSessionGen(sessionGenRef.current);
    setOpen(false);
    setMinimized(false);
    minimizedRef.current = false;
    setTxStatus(TxStatus.IDLE);
    txStatusRef.current = TxStatus.IDLE;
    setCurrentStep(0);
    setHasMinedStep(false);
    hasMinedStepRef.current = false;
    preludeStepsRef.current = null;
    setPreludeSteps(null);
    gateCopyRef.current = null;
    setGateCopy(null);
    gateInFlightRef.current = null;
    gatePhaseRef.current = null;
    confirmedCallsRef.current = undefined;
    confirmedAddressRef.current = undefined;
    clearFailure();
    setActiveConfig(null);
    configRef.current = null;
    activeSessionRef.current = null;
    setActiveSessionId(null);
  }, [
    handleInitializedAbandon,
    currentStep,
    hasMinedStep,
    userRejected,
    refusal,
    unconfirmed,
    outcomeUnknown,
    failureReason,
    clearFailure
  ]);

  // The gate calls these from user events, so the ref is always current by then.
  const handleCloseRef = useRef(handleClose);
  useEffect(() => {
    handleCloseRef.current = handleClose;
  });

  // A modal does not survive a wallet chain switch once a write has been
  // attempted. Everything the session holds past IDLE — the engine's prepared
  // calls, the failure view's Retry, the receipt it waits on — was built for
  // the chain the write started on, and nothing re-derives it for another.
  // The supported-chain guard cannot see this case on a multi-chain flow:
  // Savings on Base is as supported as Savings on mainnet, so a wallet moved
  // between them under a failed write showed Retry with nothing behind it
  // (the engine logged "not ready" and did nothing) or, on Convert, sent the
  // stale calls on the new chain. So the session ends instead, on every flow:
  //   - at IDLE the switch is legitimate — the entry rebuilds for the new
  //     chain (Savings' own network dropdown lives there) and the review is
  //     the guard's to hold — so the chain is adopted, not acted on;
  //   - in flight (INITIALIZED / LOADING) nothing closes: the wallet prompt
  //     or the broadcast must settle first, and this re-runs when it does —
  //     a success closes itself, a failure lands here and closes;
  //   - otherwise the session ends now, with a toast that says why. That
  //     includes a minimized session: its Retry is just as broken, and unlike
  //     navigation (closeOnNavigation keeps minimized sessions) a chain switch
  //     leaves nothing worth coming back to.
  // For a module that is not on the new chain this is also what lets the
  // route guard redirect: it holds while a modal is open (APP-563 #4), so the
  // order is always close first, then redirect — never both at once.
  //
  // Only while a wallet is attached: `guardChainId` falls back to the config
  // chain when the connection drops, and a wallet parked on a chain the app
  // doesn't configure would read that as a switch — it disconnected, and the
  // toast would say otherwise.
  //
  // `txStatus` is in the deps as the re-run trigger for the in-flight
  // deferral (the read goes through the ref); drop it and a switch during a
  // wallet prompt is never revisited once the prompt fails.
  useEffect(() => {
    if (!open || !configRef.current || !address) return;
    if (sessionChainRef.current === guardChainId) return;
    const status = txStatusRef.current;
    if (status === TxStatus.IDLE) {
      sessionChainRef.current = guardChainId;
      return;
    }
    if (status === TxStatus.INITIALIZED || status === TxStatus.LOADING) return;
    handleCloseRef.current();
    notifyClosedOnChainChange();
  }, [open, address, guardChainId, txStatus]);

  // A modal does not survive app navigation (APP-528 follow-up): the provider
  // is mounted above the router, so a route change under an open modal — the
  // mainnet-only page redirecting home after a wallet chain switch, the browser
  // back button — used to leave the modal floating over a page that no longer
  // owns it. The shell calls this on every pathname change. It ends a session
  // only when nothing is at stake: not while a write is in flight (INITIALIZED
  // / LOADING — the wallet prompt or the broadcast must settle), not while
  // minimized (minimize exists precisely so the user can move around the app
  // with the transaction running), and never for a session launched on the
  // destination route itself. Stable: the caller keys its effect on the
  // pathname alone, so this must not change identity as the session does.
  const closeOnNavigation = useCallback((pathname: string) => {
    if (!configRef.current) return;
    if (launchPathnameRef.current === pathname) return;
    if (minimizedRef.current) return;
    const status = txStatusRef.current;
    if (status === TxStatus.INITIALIZED || status === TxStatus.LOADING) return;
    handleCloseRef.current();
  }, []);

  // The modal's back-to-first-screen action, registered while it is mounted
  // (the screen is modal-internal state the provider can't reach otherwise).
  // Driven by the gate's returnToFirstScreen control on an enhanced-screening
  // denial (APP-517).
  const returnToFirstScreenRef = useRef<(() => void) | null>(null);
  const registerReturnToFirstScreen = useCallback((fn: (() => void) | null) => {
    returnToFirstScreenRef.current = fn;
  }, []);
  // Its back-to-review twin, for a deferred dispatch refused because what the
  // user confirmed no longer holds (see runGated).
  const returnToReviewRef = useRef<(() => void) | null>(null);
  const registerReturnToReview = useCallback((fn: (() => void) | null) => {
    returnToReviewRef.current = fn;
  }, []);

  // The exit hold is the only timer here; a provider unmounting mid-dismissal
  // has nothing left to animate.
  useEffect(() => () => (exitTimerRef.current ? clearTimeout(exitTimerRef.current) : undefined), []);

  // Hide the modal without ending the transaction. Unlike handleClose this keeps
  // activeConfig + txStatus intact (and fires no 'cancelled' analytics), so the
  // engine hook keeps running and restore() re-shows the modal mid-flight.
  const minimize = useCallback(() => {
    minimizedRef.current = true;
    setMinimized(true);
  }, []);
  const restore = useCallback(() => {
    minimizedRef.current = false;
    setMinimized(false);
  }, []);

  // While minimized the modal is hidden, so surface the transaction's progress as a
  // toast (syncing with the toast system — a legitimate external-system effect). A
  // stable id means StrictMode's double-invoke just updates the toast in place;
  // restoring/closing dismisses it. The toast itself re-opens the modal on click.
  useEffect(() => {
    if (!minimized) {
      toast.dismiss(MINIMIZED_TOAST_ID);
      return;
    }
    const config = configRef.current;
    if (!config) return;
    // Amount-aware title when the flow supplied one, else the flow's title.
    // (No subtitle fallback: status subtitles no longer exist — every launch
    // sets its own toast copy.)
    const titleFor = (state: 'loading' | 'error') => config.toast?.[state] ?? config.title;

    // SUCCESS never reaches here: it closes the session (see onSuccess), which
    // clears `minimized` in the same commit and posts its own toast.
    const inFlight = txStatus === TxStatus.LOADING || txStatus === TxStatus.INITIALIZED;
    const state = txStatus === TxStatus.ERROR ? 'error' : 'loading';
    if (txStatus !== TxStatus.ERROR && !inFlight) return;

    const lostBundle = txStatus === TxStatus.ERROR && outcomeUnknown;

    toastWithClose(
      () => (
        <MinimizedTransactionToast
          status={txStatus}
          title={lostBundle ? t`Couldn't confirm transaction` : titleFor(state)}
          hash={txHashRef.current}
          unconfirmed={lostBundle}
          onView={restore}
        />
      ),
      { id: MINIMIZED_TOAST_ID, duration: inFlight ? Infinity : 10000 }
    );

    return () => {
      toast.dismiss(MINIMIZED_TOAST_ID);
    };
  }, [minimized, txStatus, outcomeUnknown, restore]);

  // The single gate point between the user's confirm and the config callback
  // (APP-496): every way a write can start — confirm, the entry's secondary
  // CTA, retry — funnels through here, so the gate cannot be bypassed by any
  // launch site. A synchronous allow (the current stub) runs the action in the
  // same tick, preserving the contract that the engine's `onMutate` fires
  // synchronously from the user's confirm. An async verdict (the C6 signature
  // flow) resolves later, so it re-checks the session generation: the user may
  // have closed or relaunched while it was pending, and a stale allow must not
  // fire into a torn-down or newer session. Note minimize does NOT advance the
  // generation, so a verdict resolving while minimized still applies — the
  // session is alive, just hidden. A rejected verdict counts as a denial.
  // The surface an async gate drives while it holds the floor (APP-501): the
  // signature prelude step, the modal's status (+ optional copy override),
  // and — when the gate replaces the modal with its own surface — teardown.
  // Built PER GATE CALL, bound to that click's session generation: once the
  // session closes or is replaced, every control is a no-op, so a stale
  // continuation (a wallet prompt answered after close, a re-screen resolving
  // late) cannot flip the new session's status, mount a ghost prelude, or
  // leave txStatusRef=INITIALIZED on a closed provider (which would fire the
  // abandoned-request toast on the next launch). `isStale` lets the gate also
  // stop early — before prompting the wallet, the one side effect no-op
  // controls can't absorb.
  const makeGateControls = useCallback(
    (gen: number): GateControls => {
      const live = () => gen === sessionGenRef.current;
      return {
        setGateStatus: (status, copy) => {
          if (!live()) return;
          const isGatePhase = status === 'screening' || status === 'signature';
          const mapped = isGatePhase
            ? TxStatus.INITIALIZED
            : status === 'error'
              ? TxStatus.ERROR
              : TxStatus.IDLE;
          setTxStatus(mapped);
          txStatusRef.current = mapped;
          // A gate failure is not a send refused or declined, nor a revert.
          clearFailure();
          // Both phases render as INITIALIZED; the phase itself decides what a
          // close during it means (see gatePhaseRef / handleInitializedAbandon).
          gatePhaseRef.current = isGatePhase ? status : null;
          gateCopyRef.current = copy ?? null;
          setGateCopy(copy ?? null);
        },
        setPreludeSteps: steps => {
          if (!live()) return;
          preludeStepsRef.current = steps;
          setPreludeSteps(steps);
          // A signature owed again on a Retry is the step in progress, whatever
          // the last attempt failed on. A mined step keeps the run's place.
          if (steps && !hasMinedStepRef.current) setCurrentStep(0);
        },
        closeModal: () => {
          if (!live()) return;
          handleCloseRef.current();
        },
        returnToFirstScreen: () => {
          if (!live()) return;
          // IDLE first, and synchronously: the first screen must be fully live
          // again — the entry body's pushes freeze while txStatus !== IDLE, and
          // close/dismiss semantics key off the status. Phase and copy clear
          // with it, exactly like setGateStatus('idle').
          setTxStatus(TxStatus.IDLE);
          txStatusRef.current = TxStatus.IDLE;
          gatePhaseRef.current = null;
          gateCopyRef.current = null;
          setGateCopy(null);
          // A skipReview flow has no first screen: the denial hands the user
          // back to the surface that launched it, which renders the same
          // hold through useTransactionPreflight. Nor, in effect, does a
          // session with a mined step: the entry would be editable while the
          // engine's paused run still resumes the calls confirmed before.
          if (configRef.current?.skipReview || hasMinedStepRef.current) handleCloseRef.current();
          else returnToFirstScreenRef.current?.();
        },
        reportSignatureRejected: () => {
          if (!live()) return;
          emitTermsSignatureDeclined('wallet_rejected');
        },
        isStale: () => !live()
      };
    },
    [emitTermsSignatureDeclined, clearFailure]
  );

  // The chain guard's enforcement half (APP-528). The modal disables the CTAs
  // it can see are wrong-chain, but the write can also start from a path the
  // banner doesn't cover — Retry on the failure view, Confirm after Back from
  // it, or a gate verdict (screening, terms signature) resolving after the
  // wallet moved — so the check lives here too, at the single choke point,
  // read at fire time. An empty set is a chain-agnostic flow (see the contract).
  const walletOnSupportedChain = useCallback(() => {
    const config = configRef.current;
    return !config || !offSupportedChains(config.supportedChainIds, chainIdRef.current);
  }, []);

  // A wrong-chain refusal hands the modal back to its first screen, where the
  // guard's copy and switch CTA render. Never a bare no-op: the surfaces that
  // can still reach the gate while guarded — a multi-step failure's inline
  // "Try again" (which replaces the footer the guard block lives in), a gate
  // verdict resolving after the wallet moved — would otherwise leave the user
  // on a screen with nothing to wait for and no explanation.
  const refuseOffChain = useCallback((controls: GateControls) => {
    controls.setPreludeSteps(null);
    controls.returnToFirstScreen();
  }, []);

  const runGated = useCallback(
    (trigger: GateTrigger, action: () => void) => {
      // A verdict already pending for this session holds the floor — see gateInFlightRef.
      if (gateInFlightRef.current === sessionGenRef.current) return;
      const gen = sessionGenRef.current;
      const controls = makeGateControls(gen);
      if (!walletOnSupportedChain()) {
        refuseOffChain(controls);
        return;
      }
      // A confirm is the user agreeing to what the screen shows, so it fixes
      // the calls and the account; a retry re-sends what was already confirmed.
      if (trigger !== 'retry') {
        const getNextCalls = configRef.current?.getNextCalls;
        const calls = getNextCalls?.();
        confirmedCallsRef.current = calls ? encodeCalls(calls) : undefined;
        // Fails closed, so every confirm of this flow is refused: report it, or
        // the loop is invisible.
        if (calls && confirmedCallsRef.current === null) {
          reportError(new Error('Confirmed calls could not be encoded'), {
            module: 'transactions',
            flow: configRef.current?.analytics?.flow ?? 'unknown',
            action: configRef.current?.analytics?.action ?? 'unknown',
            type: 'call_snapshot_unencodable',
            extra: { calls: calls.map(call => ({ to: call.to, functionName: call.functionName })) }
          });
        }
        confirmedAddressRef.current = addressRef.current;
      }
      // Refuses a deferred dispatch: back to the review to confirm again, at IDLE
      // so it re-renders against the current figures. A skipReview flow has no review here; it closes
      // back to the surface that launched it, like the gate's denials. So does
      // a session with a mined step: the engine's paused run would resume the
      // calls confirmed before the refusal, not what the review re-renders, so
      // the user reopens the flow and it rebuilds from the current state.
      // Returns whether it closed the modal rather than returning to the review.
      const refuseDispatch = (): boolean => {
        const closes = !!configRef.current?.skipReview || hasMinedStepRef.current;
        controls.setPreludeSteps(null);
        controls.setGateStatus('idle');
        if (closes) handleCloseRef.current();
        else returnToReviewRef.current?.();
        return closes;
      };
      // Whether the calls the flow would send now are still ones the user
      // confirmed. The review freezes once the transaction leaves IDLE while the
      // engine keeps rebuilding from live quotes, so every dispatch re-checks —
      // a confirm resolved synchronously trivially passes, a gate verdict or a
      // Retry arriving after the quote moved does not.
      const callsStillConfirmed = () => {
        const getNextCalls = configRef.current?.getNextCalls;
        if (!getNextCalls) return true;
        const confirmed = confirmedCallsRef.current;
        const live = encodeCalls(getNextCalls());
        return !!confirmed && !!live && isTailOf(live, confirmed, configRef.current?.callMatches);
      };
      const dispatch = () => {
        if (addressRef.current?.toLowerCase() !== confirmedAddressRef.current?.toLowerCase()) {
          const closed = refuseDispatch();
          notifyDispatchRefused(addressRef.current ? 'account' : 'disconnect', closed);
          return;
        }
        // The calls can hold steady while the flow's own gating turns against
        // them (an acknowledgement lapsing, a module halting since the confirm).
        // Not on a retry after a mined step: the run itself has moved the
        // balances the form checks (a conversion leg spends the input), and a
        // stalled step is unprepared until the engine re-simulates it. What is
        // left to send is still held to the confirmed calls.
        const checkFormGating = trigger !== 'retry' || !hasMinedStepRef.current;
        if (
          !callsStillConfirmed() ||
          configRef.current?.getDispatchBlocked?.() ||
          (checkFormGating && configRef.current?.getConfirmDisabled?.())
        ) {
          notifyDispatchRefused('calls', refuseDispatch());
          return;
        }
        if (gatePhaseRef.current === 'signature') gatePhaseRef.current = 'signed';
        action();
      };
      // The chain the click was made on: a verdict must not fire the action
      // on any other, supported or not (see the chain-change close above).
      const chainAtClick = chainIdRef.current;
      const verdict = gate({
        trigger,
        // Read at fire time (like the config callbacks): editable flows keep
        // this live via updateModalContent until the engine starts.
        usdValue: configRef.current?.usdValue,
        controls
      });
      if (verdict instanceof Promise) {
        gateInFlightRef.current = gen;
        verdict
          .then(
            v => {
              if (gen !== sessionGenRef.current || !v.allow) return;
              // Re-checked: the wallet may have switched while the verdict
              // (a screening call, a signature prompt) was pending, and the
              // form has since rebuilt its calldata against the new chain. A
              // move between two supported chains is refused the same way:
              // the first screen re-derives for the chain the wallet is on —
              // and since the guard has nothing to say there, a toast does.
              if (!walletOnSupportedChain()) {
                refuseOffChain(controls);
                return;
              }
              if (chainIdRef.current !== chainAtClick) {
                refuseOffChain(controls);
                notifyReviewAgainOnChainChange();
                return;
              }
              dispatch();
            },
            () => {}
          )
          .finally(() => {
            // Only release a latch we still own: launch/close reset it, and a
            // NEW session may have latched its own verdict by now.
            if (gateInFlightRef.current === gen) gateInFlightRef.current = null;
          });
        return;
      }
      if (verdict.allow) dispatch();
    },
    [gate, makeGateControls, walletOnSupportedChain, refuseOffChain]
  );

  // Config callbacks are read through the ref at fire time (not the render's
  // closure): a two-action entry swaps `onConfirm`/`onRetry` via
  // updateModalContent in the same click that executes, and the ref is the
  // synchronously-assigned copy. After close the ref is null and these are
  // no-ops — an exiting modal's snapshot can no longer start anything.
  const gatedConfirm = useCallback(
    () => runGated('confirm', () => configRef.current?.onConfirm()),
    [runGated]
  );
  const gatedSecondaryConfirm = useCallback(
    () => runGated('secondaryConfirm', () => configRef.current?.onSecondaryConfirm?.()),
    [runGated]
  );

  const handleRetry = useCallback(() => {
    const preludeBefore = preludeStepsRef.current?.length ?? 0;
    // The reset lives inside the gate: a denied retry must leave the failure
    // view in place, not clear it and then do nothing.
    runGated('retry', () => {
      if (hasMinedStepRef.current) {
        // The engine resumes at the failed write; shift past any prelude the gate dropped.
        const added = (preludeStepsRef.current?.length ?? 0) - preludeBefore;
        if (added < 0) setCurrentStep(s => s + added);
        preludeAddedOnRetryRef.current = Math.max(added, 0);
      } else {
        resetTransactionProgress();
      }

      // A new attempt: nothing of it has reached the wallet yet.
      writeStageRef.current = 'none';
      if (configRef.current?.onRetry) {
        configRef.current.onRetry();
        return;
      }

      configRef.current?.onConfirm();
    });
  }, [runGated, resetTransactionProgress]);

  // A settle callback belongs to the running session only if BOTH its closure
  // and the write it reports on were made in the current generation (see
  // writeGenRef). Either mismatch means the caller is an engine from a session
  // that was closed or abandoned, and it must drop itself.
  const isStaleWrite = useCallback(
    (gen: number) =>
      gen !== sessionGenRef.current ||
      (writeGenRef.current !== null && writeGenRef.current !== sessionGenRef.current),
    []
  );

  // A settle for a hash other than the one this session broadcast is another
  // transaction's — an abandoned write landing while a new one is in flight.
  // Skipped for Safe wallets, where the two hashes differ legitimately: the
  // engine reports the safeTxHash at onStart and the real transaction hash at
  // onSuccess. `isSafeWallet` is the broader test of the two (it also covers a
  // Safe address reached through another connector), so this only ever errs
  // towards accepting a settle — never towards dropping a real one.
  const isForeignHash = useCallback(
    (hash?: string) => !isSafeWallet && !!hash && !!writeHashRef.current && hash !== writeHashRef.current,
    [isSafeWallet]
  );

  // Each callback closes over the `sessionGen` of the render that created it
  // and drops itself when the generation has moved on — the caller is an
  // engine from a session that was closed or abandoned.
  const onMutate = useCallback(
    (variables?: TxMutateVariables) => {
      if (sessionGen !== sessionGenRef.current) return;
      // Latch the write to this session; the settle callbacks check it. Fires
      // synchronously from the user's confirm, so it can trust its closure.
      writeGenRef.current = sessionGenRef.current;
      writeHashRef.current = undefined;
      writeStageRef.current = 'inWallet';
      // The engine taking over ends the gate's turn at the copy and the
      // status: from here the flow's own narration applies (otherwise "sign
      // in your wallet" would hang over the whole transaction), and an
      // INITIALIZED abandoned from here on is a real wallet transaction.
      gateCopyRef.current = null;
      setGateCopy(null);
      gatePhaseRef.current = null;
      // Advance the step from a ref, not inside the setTxStatus updater (StrictMode double-invokes it).
      if (txStatusRef.current === TxStatus.INITIALIZED || txStatusRef.current === TxStatus.LOADING) {
        setCurrentStep(s => s + 1);
      }
      // A sequential engine dispatches the next call only once the previous
      // receipt landed, so a write arriving over LOADING means a step mined.
      if (txStatusRef.current === TxStatus.LOADING) markMinedStep();
      setTxStatus(TxStatus.INITIALIZED);
      txStatusRef.current = TxStatus.INITIALIZED;
      txHashRef.current = undefined;

      // Track transaction started; approve legs report action 'approve' (dev parity)
      const analytics = configRef.current?.analytics;
      if (analytics) {
        const step = analytics.stepOf?.(variables, flowIdRef.current);
        lastStepActionRef.current = step?.action;
        trackTransactionStarted({
          widgetName: analytics.widgetName,
          chainId,
          action: step?.action ?? (variables?.functionName === 'approve' ? 'approve' : analytics.action),
          flow: analytics.flow,
          data: step?.data ? { ...analytics.data, ...step.data } : analytics.data,
          flowId: flowIdRef.current
        });
      }
    },
    [sessionGen, chainId, trackTransactionStarted, markMinedStep]
  );

  const onStart = useCallback(
    (hash?: string) => {
      if (isStaleWrite(sessionGen)) return;
      writeHashRef.current = hash;
      writeStageRef.current = 'sent';
      setTxStatus(TxStatus.LOADING);
      txStatusRef.current = TxStatus.LOADING;
      if (hash) {
        txHashRef.current = hash;
      }
    },
    [sessionGen, isStaleWrite]
  );

  const onSuccess = useCallback(
    (hash?: string, blockNumber?: bigint) => {
      // Ahead of the session guard: a transaction that mined after its modal
      // was closed still lands in the history tables, which lag the receipt
      // by the indexer's catch-up. The session's latched chain, not the
      // config's: a batch receipt can land after a network switch.
      const txChainId = sessionChainRef.current;
      void refreshHistoryAfterTx(queryClient, { chainId: txChainId, blockNumber });
      if (isStaleWrite(sessionGen) || isForeignHash(hash)) return;
      setTxStatus(TxStatus.SUCCESS);
      txStatusRef.current = TxStatus.SUCCESS;
      if (hash) {
        txHashRef.current = hash;
      }

      // Track transaction completed (success)
      const analytics = configRef.current?.analytics;
      if (analytics) {
        trackTransactionCompleted({
          widgetName: analytics.widgetName,
          chainId: txChainId,
          txStatus: 'success',
          txHash: hash,
          action: analytics.action,
          flow: analytics.flow,
          data: { ...analytics.data, ...analytics.completedData?.() },
          flowId: flowIdRef.current
        });
      }

      // Captured alongside `analytics`, BEFORE the consumer callback: the
      // close below tears the session down (configRef included), and a
      // consumer that relaunched from its own onSuccess would otherwise put
      // the new flow's copy on this transaction's toast.
      const config = configRef.current;

      configRef.current?.onSuccess?.();
      // Rotate AFTER the consumer callback so anything it emits joins this flow
      if (analytics) {
        startNewFlow();
      }

      // A confirmed transaction no longer holds the modal: it closes itself and
      // the outcome moves to a toast (Figma 859:35901). Dismiss any minimized
      // toast first, so the two never sit stacked.
      if (config) {
        toast.dismiss(MINIMIZED_TOAST_ID);
        const successTitle = config.toast?.success ?? config.title;
        const txHash = hash ?? txHashRef.current;
        toastWithClose(
          () => (
            <TransactionSuccessToast
              title={successTitle}
              hash={txHash}
              href={txHash ? getTransactionLink(txChainId, address, txHash, isSafeWallet) : undefined}
            />
          ),
          { id: SUCCESS_TOAST_ID, duration: 10000 }
        );
      }
      // Via the ref so this callback doesn't churn on every currentStep
      // change (it is handed to every engine hook). The close
      // snapshots the SUCCESS screen for the modal's 300ms exit, so the
      // handoff reads as the modal leaving, not blinking out.
      handleCloseRef.current();
    },
    [sessionGen, address, isSafeWallet, trackTransactionCompleted, startNewFlow, isStaleWrite, isForeignHash]
  );

  const onError = useCallback(
    (error: Error, hash?: string) => {
      // A refusal BEFORE any write (the batch engine's cross-chain backstop,
      // APP-528) arrives hashless at IDLE: no onMutate latched writeGenRef for
      // this session, so the stale-write test — which exists to drop a
      // PREVIOUS session's late settle — would drop it on any page that has
      // already sent a transaction, leaving the modal on "Preparing". For a
      // refusal the session generation alone says whether it is ours. So for
      // one on a Retry, at ERROR, in a session that has written nothing, and for
      // one right after the signature prelude, at the INITIALIZED the gate left
      // standing. A typed refusal is always this session's: no wallet write
      // produces one, whatever its text says. An untyped wallet rejection there
      // is no refusal: it can only be a prompt an earlier session abandoned.
      const refusedAfterSignature =
        !hash &&
        txStatusRef.current === TxStatus.INITIALIZED &&
        gatePhaseRef.current === 'signed' &&
        (error instanceof TransactionRefusedError || !isUserRejectedRequestError(error));
      const unknown = error instanceof TransactionOutcomeUnknownError;
      const refreshAfterPossibleSend = () => {
        void refreshHistoryAfterTx(queryClient, { chainId: sessionChainRef.current });
        void queryClient.invalidateQueries({
          predicate: query => query.queryKey[0] !== 'callsStatus' && query.meta?.history === undefined
        });
      };
      // A lost bundle was sent, even when its modal closed back to IDLE first.
      const preWriteRefusal =
        !unknown &&
        (refusedAfterSignature ||
          (!hash &&
            (txStatusRef.current === TxStatus.IDLE ||
              (txStatusRef.current === TxStatus.ERROR && writeGenRef.current !== sessionGenRef.current))));
      if (unknown) {
        // It may have executed: bring history and on-chain reads up to date, so
        // the page shows it and a relaunch reviews current figures. Ahead of the
        // session guard, like onSuccess: the modal may have closed mid-send.
        // Not the batch status query itself, whose failure brought us here, nor
        // history, whose refresh lets a first load or a load more finish.
        refreshAfterPossibleSend();
      }
      if (
        preWriteRefusal
          ? sessionGen !== sessionGenRef.current
          : isStaleWrite(sessionGen) || isForeignHash(hash)
      ) {
        return;
      }
      // The wallet never reported sending this attempt's write (APP-722).
      // Certain when no write reached the wallet: a Retry the engine refused,
      // or a stalled step, whose call stopped simulating before the wallet saw
      // it. Otherwise the write sat in the wallet and failed there (its prompt
      // expired or was closed, its gas estimate or RPC call failed), which is
      // not proof nothing went out: a send whose response was lost, or a
      // bundle the wallet ran as separate transactions, can land too.
      const stalled = isStalledStep(error);
      const neverBroadcast = writeStageRef.current !== 'sent' || stalled;
      const surelyNotSent = writeStageRef.current === 'none' || stalled;
      // The node refused the send: the wallet can't pay its network fee, so
      // nothing went out, whichever engine sent it.
      const insufficientFunds = isInsufficientFunds(error);
      setTxStatus(TxStatus.ERROR);
      txStatusRef.current = TxStatus.ERROR;
      const rejected = isUserRejectedRequestError(error);
      const unauthorized = isUnauthorizedRequestError(error);
      // The wallet's answer to a send couldn't be read, so it may have gone out anyway.
      // The Safe App always answers: an error there is its final word.
      const unread =
        !isSafeApp && !rejected && !unauthorized && !preWriteRefusal && isUnreadWalletSend(error);
      const inDoubt = unknown || unread;
      if (unread) refreshAfterPossibleSend();
      setUserRejected(rejected);
      setOutcomeUnknown(inDoubt);
      // A Reject has its own copy; a send the wallet didn't allow, or one that reverted, says why.
      const reason =
        rejected || inDoubt || insufficientFunds
          ? undefined
          : unauthorized
            ? t`Your wallet didn't allow this request. Reconnect it and try again.`
            : revertMessage(error);
      setFailureReason(reason);
      const unconfirmedCopy = insufficientFunds ? undefined : unconfirmedReason(error);
      // A bridge refusal can come on a Retry too, after the first attempt failed.
      // A write the wallet never reported sending, with nothing more specific
      // to say, reads as not sent, not rolled back: the rollback copy is for a
      // transaction the network saw (APP-722).
      setRefusal(
        error instanceof TransactionRefusedError
          ? { reason: error.message, final: error.final }
          : insufficientFunds
            ? { final: false, insufficientFunds: true }
            : preWriteRefusal
              ? { final: false }
              : neverBroadcast && !rejected && !inDoubt && !reason && !unconfirmedCopy
                ? surelyNotSent
                  ? { final: false }
                  : { final: false, mayHaveSent: true }
                : null
      );
      setUnconfirmed(unconfirmedCopy ? { reason: unconfirmedCopy } : null);
      if (hash) {
        txHashRef.current = hash;
      }
      // The send was refused, not the signature: the stepper moves onto the send
      // step and the gate's turn is over. Without a mined step the Retry put the
      // stepper back on the signature row, so the send is the next one. After a
      // mined step it stayed on the failed write, which only a newly owed
      // prelude pushed down; moving it any further would mark the refused send
      // completed.
      if (refusedAfterSignature) {
        const advance = hasMinedStepRef.current ? preludeAddedOnRetryRef.current : 1;
        if (advance) setCurrentStep(s => s + advance);
        gatePhaseRef.current = null;
        gateCopyRef.current = null;
        setGateCopy(null);
      }
      // A run that stalls after a mined step never hands its next call to the
      // wallet, so no write reports the mined step or moves the stepper onto
      // the step that stalled; the engine's error does both.
      if (isStalledStep(error)) {
        markMinedStep();
        setCurrentStep(s => s + 1);
      }

      // Track transaction completed (error). Bounded classification props only —
      // never the raw message, which can embed addresses and calldata. A wallet
      // rejection is the user backing out, not a failure (APP-444 D1). A
      // pre-write refusal never started a transaction, so it completes none.
      const analytics = preWriteRefusal ? undefined : configRef.current?.analytics;
      if (analytics) {
        const classification = classifyTransactionError(error, !!hash);
        trackTransactionCompleted({
          widgetName: analytics.widgetName,
          chainId: sessionChainRef.current,
          txStatus: classification.is_user_rejection ? 'cancelled' : 'error',
          txHash: hash,
          action: analytics.action,
          flow: analytics.flow,
          data: { ...analytics.data, ...classification, ...failedStepData(analytics) },
          flowId: flowIdRef.current
        });
      }

      const normalizedError = toError(error);

      if (shouldCaptureTransactionError(normalizedError)) {
        const flowAnalytics = configRef.current?.analytics;
        const flow = flowAnalytics?.flow ?? 'unknown';
        const action = flowAnalytics?.action ?? 'unknown';
        // The contract's own reason (a custom error's name or a selector, never its
        // arguments; a reason string with addresses and amounts blanked out), so
        // Sentry shows which reverts users hit.
        const revert = revertReport(normalizedError)?.reason;
        reportError(normalizedError, {
          module: 'transactions',
          flow,
          action,
          type: preWriteRefusal
            ? 'transaction_refused'
            : unknown
              ? 'transaction_outcome_unknown'
              : 'transaction_error',
          level: unknown ? 'warning' : undefined,
          tags: revert ? { revert_reason: revert } : undefined,
          // Every revert has the same message; one issue per flow and action instead of one for all.
          fingerprint:
            normalizedError instanceof TransactionRevertedError
              ? ['transaction-reverted', flow, action]
              : undefined,
          extra: {
            chainId: sessionChainRef.current,
            txHash: hash,
            isSafeWallet,
            widget: flowAnalytics?.widgetName ?? 'unknown',
            analyticsData: flowAnalytics?.data ?? null
          }
        });
      }

      configRef.current?.onError?.();
      // Rotate AFTER the consumer callback so anything it emits joins this flow
      if (analytics) {
        startNewFlow();
      }
    },
    [
      sessionGen,
      isSafeWallet,
      isSafeApp,
      trackTransactionCompleted,
      startNewFlow,
      isStaleWrite,
      isForeignHash,
      markMinedStep,
      failedStepData
    ]
  );

  // Stable while its members are (LOW-churn): the provider value below is
  // memoized, and an unmemoized wrapper object here would defeat it.
  const txCallbacks: TxCallbacks = useMemo(
    () => ({ onMutate, onStart, onSuccess, onError }),
    [onMutate, onStart, onSuccess, onError]
  );

  const modalView: TransactionModalView | null = activeConfig
    ? {
        config: activeConfig,
        txStatus,
        currentStep,
        hasMinedStep,
        userRejected,
        refusal,
        unconfirmed,
        outcomeUnknown,
        failureReason,
        preludeSteps,
        gateCopy
      }
    : exitingView;

  // Chain guard (APP-528): the modal survives a wallet chain switch (the
  // provider is mounted above the router, so a mainnet-only product page can
  // redirect underneath while its modal stays open), and its editable body then
  // rebuilds calldata against the new chain — resolving a product address on a
  // chain it doesn't live on. Sending that succeeds against a codeless (or
  // attacker-occupied) address. So while a flow's supported set is declared and
  // the connected wallet has left it, block every first-screen CTA and offer a
  // switch back. Read off `modalView.config` (not `activeConfig`) so a modal
  // animating away doesn't flash the guard as it leaves. Applies whenever no
  // write is in flight — IDLE, but also ERROR and the terminal states — and
  // is off only while INITIALIZED/LOADING, when the calldata is already in the
  // wallet's hands. At ERROR it is a backstop only: a wallet switch after a
  // write closes the session (see the chain-change close above) before the
  // guard could render, and a modal opened off-chain never gets past IDLE.
  // `runGated` enforces the same check at fire time; this is the user-facing
  // half.
  const guardConfig = modalView?.config;
  const noWriteInFlight = txStatus !== TxStatus.INITIALIZED && txStatus !== TxStatus.LOADING;
  const chainGuardActive =
    !!guardConfig && noWriteInFlight && offSupportedChains(guardConfig.supportedChainIds, guardChainId);
  const guardTargetChainId = chainGuardActive
    ? chainSwitchTarget(
        guardConfig.supportedChainIds,
        chains.map(c => c.id)
      )
    : undefined;
  const guardTargetName = chains.find(c => c.id === guardTargetChainId)?.name;
  // A wallet the dapp must not switch (a Safe — `canSwitchChain` on
  // NetworkSwitchContext says why) gets no switch button, only the explanatory
  // block; the guard still disables the CTAs (APP-486).
  const guardCanSwitch = guardTargetChainId !== undefined && canSwitchChain;
  const switchGuardChain = useCallback(
    (source: NetworkSwitchSource = 'transaction_modal') => {
      if (guardTargetChainId === undefined) return;
      handleSwitchChain({ chainId: guardTargetChainId, source });
    },
    [guardTargetChainId, handleSwitchChain]
  );
  const onGuardSwitchClick = useCallback(() => switchGuardChain(), [switchGuardChain]);

  // Opening a product's modal is asking for that product, so it resolves its
  // chain the way arriving on its page does — the route guard's rule (c), just
  // without a URL to change. Portfolio is where this matters: its in-place
  // actions reach mainnet-only products from a surface that runs anywhere, so
  // without this the user meets a wall in a modal they opened to transact.
  //
  // Latched to the modal session, which is the counterpart of the route guard's
  // one prompt per module visit. The FIRST evaluation of a session is the only
  // one that can fire, whether or not it does anything: that is what keeps the
  // guard turning active LATER — the APP-528 case, where the user switches the
  // wallet with the modal already open — from yanking them back. That change is
  // deliberate and gets the CTA, not a prompt. A decline is covered by the same
  // latch, so the guard block stays put rather than asking twice.
  //
  // Nor when the route guard is already waiting on the wallet for that same
  // chain (a module visit's switch the wallet has not answered). A second
  // request only queues behind the first — a wallet that does recover then
  // refuses it as already pending — and, being the modal's own, it would hold
  // the guard's switch button in its loading state for as long as the wallet
  // sat on it, a dead end with nothing saying why (APP-591). Skipped, the
  // button stays live: pressing it is the user asking again.
  const autoSwitchedSessionRef = useRef<number | null>(null);
  useEffect(() => {
    if (autoSwitchedSessionRef.current === sessionGen) return;
    autoSwitchedSessionRef.current = sessionGen;
    // `activeConfig`, not the guard's own `guardConfig`: closing ALSO bumps the
    // generation (so late engine callbacks see themselves as stale) while the
    // view lingers as `exitingView` for its exit animation. The guard is still
    // live against the closing flow's config through that window, so keying on
    // the generation alone reads a close as an open and prompts the wallet for
    // a modal the user just dismissed — including on the route guard's own
    // redirect, which closes modals as it navigates.
    if (!activeConfig) return;
    if (!chainGuardActive || !guardCanSwitch) return;
    if (pendingSwitch?.to === guardTargetChainId) return;
    switchGuardChain('transaction_modal_auto');
  }, [
    sessionGen,
    activeConfig,
    chainGuardActive,
    guardCanSwitch,
    switchGuardChain,
    pendingSwitch,
    guardTargetChainId
  ]);
  const chainGuard = chainGuardActive
    ? {
        // The chain the guard is judging, not the one wagmi has pinned. Reading
        // `chainId` here named the config's fallback — so a wallet parked on an
        // unconfigured network produced "isn't available on Tenderly. Switch to
        // Tenderly", naming the same chain twice. An unconfigured chain has no
        // name to give (the config is the only registry the app carries), and
        // undefined is right: the copy says "this network" instead of guessing.
        currentName: chains.find(c => c.id === guardChainId)?.name,
        targetName: guardTargetName,
        onSwitch: guardCanSwitch ? onGuardSwitchClick : undefined,
        // The guard's CTA shows the DS loading state while the wallet is
        // answering OUR switch request (not some other surface's).
        switching: switchPending && switchVariables?.chainId === guardTargetChainId,
        reason: guardConfig.chainGuardReason
      }
    : null;

  // The gate's prelude steps render ahead of the flow's own list. Composed at
  // render (not written into the config) so a retry that no longer needs the
  // prelude — the signature landed on a previous attempt — restarts with the
  // config's steps alone and step 0 meaning the first real step again.
  const modalSteps = modalView
    ? modalView.preludeSteps
      ? [...modalView.preludeSteps, ...(modalView.config.steps ?? [])]
      : modalView.config.steps
    : undefined;

  // Memoized: TransactionProvider is composed under ConnectedProvider (the
  // gate reads terms/auth state), so without this every terms or auth state
  // change would hand a fresh context value to every useTransaction consumer.
  const failureMayStillMine = txStatus === TxStatus.ERROR && (outcomeUnknown || unconfirmed !== null);
  const contextValue = useMemo<TransactionContextValue>(
    () => ({
      launch,
      updateModalContent,
      isModalOpen: open,
      minimize,
      restore,
      isMinimized: minimized,
      activeSessionId,
      closeOnNavigation,
      txCallbacks,
      txStatus,
      failureMayStillMine
    }),
    [
      launch,
      updateModalContent,
      open,
      minimize,
      restore,
      minimized,
      activeSessionId,
      closeOnNavigation,
      txCallbacks,
      txStatus,
      failureMayStillMine
    ]
  );

  return (
    <TransactionContext.Provider value={contextValue}>
      <EntrySlotContext.Provider value={entrySlotEl}>
        {/* Only page surfaces read the preflight hook (see useTransactionPreflight). */}
        <PreflightHookContext.Provider value={usePreflight}>{children}</PreflightHookContext.Provider>
        {/* In-flight hook host: kept mounted (hidden) for the modal's whole lifetime,
            OUTSIDE the Radix dialog, so minimizing (which unmounts the dialog body)
            never tears down a running transaction. It portals its visible inputs into
            the modal's entry slot when present. See `backgroundContent` in the contract. */}
        {/* Held through the exit alongside the modal itself: this is where the
            widget that portals its inputs into the modal's entry slot lives, so
            unmounting it on close emptied the modal's body a beat before the
            modal had finished animating away. */}
        {modalView?.config.backgroundContent && (
          <div hidden key={`bg-${launchCount}`}>
            {modalView.config.backgroundContent}
          </div>
        )}
        {/* Live state while the modal is up; the retained snapshot while it is
            animating away, which is the only time activeConfig is null here. */}
        {modalView && (
          <TransactionModal
            key={launchCount}
            // Already false by the time the snapshot is rendering — that is
            // what tells Radix to play the exit rather than the enter.
            open={open && !minimized && !!activeConfig}
            registerEntrySlot={setEntrySlotEl}
            registerReturnToFirstScreen={registerReturnToFirstScreen}
            registerReturnToReview={registerReturnToReview}
            onClose={handleClose}
            onMinimize={minimize}
            title={modalView.config.title}
            transactionTitle={modalView.config.transactionTitle}
            reviewTitle={modalView.config.reviewTitle}
            subtitles={modalView.config.subtitles}
            transactionContent={modalView.config.transactionContent}
            transactionScreenContent={modalView.config.transactionScreenContent}
            aside={modalView.config.aside}
            entry={modalView.config.entry}
            rightHeaderComponent={modalView.config.rightHeaderComponent}
            titleBadge={modalView.config.titleBadge}
            onConfirm={gatedConfirm}
            // Only defined when the config carries the callback — the modal
            // keys the two-CTA footer off its presence.
            onSecondaryConfirm={modalView.config.onSecondaryConfirm ? gatedSecondaryConfirm : undefined}
            onReviewStage={handleReviewStage}
            onRetry={handleRetry}
            onBack={handleBack}
            backLocked={modalView.hasMinedStep}
            txStatus={modalView.txStatus}
            confirmLabel={modalView.config.confirmLabel}
            confirmDisabled={modalView.config.confirmDisabled}
            bundled={modalView.config.bundled}
            errorMessage={modalView.config.errorMessage}
            successLabel={modalView.config.successLabel}
            errorLabel={modalView.config.errorLabel}
            steps={modalSteps}
            currentStep={modalView.currentStep}
            userRejected={modalView.userRejected}
            refusal={modalView.refusal}
            unconfirmed={modalView.unconfirmed}
            outcomeUnknown={modalView.outcomeUnknown}
            failureReason={modalView.failureReason}
            gateCopy={modalView.gateCopy}
            preflight={preflight}
            chainGuard={chainGuard}
            skipReview={modalView.config.skipReview}
            scrimHandoff={modalView.config.scrimHandoff}
          />
        )}
      </EntrySlotContext.Provider>
    </TransactionContext.Provider>
  );
}

export function useTransaction() {
  const ctx = useContext(TransactionContext);
  if (!ctx) {
    throw new Error('useTransaction must be used within a TransactionProvider');
  }
  return ctx;
}
