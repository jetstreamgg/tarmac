import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatUnits, type Hex } from 'viem';
import type { MinedLeg } from '@/hooks/hooks';
import { useChains, useConfig, useConnection } from 'wagmi';
import { getPublicClient } from 'wagmi/actions';
import { t } from '@lingui/core/macro';
import { useIsSafeWallet } from '@/hooks';
import { useIsSafeApp } from '@/hooks/wallet/useIsSafeApp';
import { TransactionRefusedError } from '@/hooks/shared/useTransactionOutcome';
import { TxStatus } from '@/modules/ui/lib/txStatus';
import { useNetworkSwitch } from '@/modules/ui/context/NetworkSwitchContext';
import { useTransaction } from '@/modules/ui/context/TransactionContext';
import type { TxCallbacks } from '@/modules/ui/context/transactionContract';
import { useResetUnfinishedRunOnClose } from '@/modules/ui/hooks/useResetUnfinishedRunOnClose';
import { useMinimizedSessionLock } from '@/modules/ui/hooks/useMinimizedSessionLock';
import { TransactionAmountHero } from '@/modules/ui/components/TransactionAmountHero';
import { stepFailureDetail, type TransactionStep } from '@/modules/ui/components/transactionStepsModel';
import { runMockLegs } from '../adapters/mockAdapter';
import { CctpConvertReview } from '../components/CctpConvertReview';
import {
  isNativeDepositNetwork,
  isOpStackNetwork,
  type NativeDepositNetwork,
  type OpStackNetworkId
} from '../adapters/nativeDeposit/contracts';
import { bridgedAmount, formatExactUsds } from '../model/bridgeAmount';
import { guardChainId, type BridgeNetworkId } from '../model/networks';
import { CCTP_CONVERT_FUNCTION, cctpBurnAmount, isCctpClaimOnly } from '../adapters/cctp/calls';
import { CLAIM_LEG_DROPPED_MS, readCctpConvertOffer, readNextLeg } from '../adapters/cctp/convert';
import {
  canLaunchAction,
  canConvert,
  canLaunchConvert,
  canLaunchKeepalive,
  dropSentAction,
  recordAction,
  recordActionSent,
  forgetNextLeg,
  recordNextLeg,
  isSettled,
  actionLandedOnChain,
  showsActionButton
} from '../model/pendingTransitions';
import { claimsFromDestinationWallet } from '../model/recipient';
import type { PendingBridge, PendingBridgeAction, PendingBridgeNextAction } from '../model/types';
import { formatBigInt } from '@/utils';
import { usdsToNumber } from '../model/usds';
import { openClaimedSale } from '../store/saleIntentStore';
import { pendingBridgeStore } from '../store/pendingStore';
import { withActionRecording } from '../tracking/actionRecording';
import { readsBalanceOn } from './balanceQueries';
import { cctpConvertModal, convertSteps, convertToast } from './cctpConvertModal';
import { useArbitrumRedeemLegs } from './useArbitrumRedeemLegs';
import { CCTP_CLAIM_FUNCTION, useCctpClaimLegs } from './useCctpClaimLegs';
import { useCctpConvertLegs } from './useCctpConvertLegs';
import {
  useNativeWithdrawalActionLegs,
  type NativeWithdrawalLegAction
} from './useNativeWithdrawalActionLegs';
import { useOpStackReplayLegs } from './useOpStackReplayLegs';
import { usePendingScope } from './usePendingScope';
import { useSendWhenPrepared } from './useSendWhenPrepared';
import { useBridgeBatch } from './useBridgeBatch';
import {
  bridgeEventContext,
  bridgeTransactionAnalytics,
  type BridgeTracker
} from '../analytics/bridgeTracker';
import { useBridgeTrackerFactory } from '../analytics/useBridgeAnalytics';

/**
 * The action the legs build: a deposit's replay on an OP Stack L2 or redeem or
 * keepalive on Arbitrum, a native withdrawal's prove, finalize or relay retry
 * on Ethereum, or a CCTP claim or its conversion on Ethereum.
 */
type Recovery =
  | {
      kind: 'withdrawal';
      action: NativeWithdrawalLegAction;
      network: NativeDepositNetwork;
      bridge: PendingBridge;
      chainId: number;
    }
  | { kind: 'replay'; network: OpStackNetworkId; routeData?: Record<string, string>; chainId: number }
  | { kind: 'cctp-claim'; routeData?: Record<string, string>; chainId: number }
  | {
      kind: 'cctp-convert';
      amount: bigint;
      bridged: bigint;
      chainId: number;
      scope: string;
      bridgeId: string;
    }
  | {
      kind: 'redeem';
      action: 'redeem' | 'keepalive';
      routeData?: Record<string, string>;
      chainId: number;
    };

/** The card a claim run was confirmed for: its later legs are kept on it (not a Safe's), even once the modal closed. */
type ClaimRun = {
  scope: string;
  bridgeId: string;
  safe?: boolean;
  /** Records each leg of this run from its receipt (not a Safe's). */
  onLegMined?: (leg: MinedLeg) => void;
};
const isClaimRun = (context: unknown): context is ClaimRun =>
  typeof context === 'object' && context !== null && 'bridgeId' in context;

/** A bundle has no hash until it mines: the action is sent under the wallet's calls id, which the tracker resolves. */
const recordBundleSent = (action: 'claim' | 'convert') => (id: string, context?: unknown) => {
  if (!isClaimRun(context) || context.safe) return;
  pendingBridgeStore.update(context.scope, context.bridgeId, current =>
    recordActionSent(current, { action, txHash: id, at: Date.now(), bundle: true })
  );
};

const recoveryOf = (
  scope: string,
  bridge: PendingBridge,
  action: PendingBridgeNextAction,
  chainId: number,
  amount: bigint | undefined
): Recovery | undefined => {
  if (action === 'claim' && bridge.routeKind === 'cctp' && bridge.to === 'ethereum')
    return { kind: 'cctp-claim', routeData: bridge.routeData, chainId };
  if (action === 'convert' && amount !== undefined)
    return {
      kind: 'cctp-convert',
      amount,
      bridged: cctpBurnAmount(bridge.amount),
      chainId,
      scope,
      bridgeId: bridge.id
    };
  if (
    bridge.routeKind === 'native' &&
    bridge.to === 'ethereum' &&
    isNativeDepositNetwork(bridge.from) &&
    (action === 'prove' || action === 'finalize' || action === 'replay')
  )
    return { kind: 'withdrawal', action, network: bridge.from, bridge, chainId };
  if (bridge.from !== 'ethereum') return undefined;
  if (action === 'replay' && isOpStackNetwork(bridge.to))
    return { kind: 'replay', network: bridge.to, routeData: bridge.routeData, chainId };
  if ((action === 'redeem' || action === 'keepalive') && bridge.to === 'arbitrum')
    return { kind: 'redeem', action, routeData: bridge.routeData, chainId };
  return undefined;
};

/** Why a card's action button is disabled, when the user has to act elsewhere. */
export type DestinationActionHint =
  | { kind: 'safe-executing' }
  | { kind: 'action-sent'; network: BridgeNetworkId }
  | { kind: 'switch-network'; network: BridgeNetworkId; safe: boolean };

const actionCopy = (action: PendingBridgeNextAction, amount: string, symbol: string, withdrawal: boolean) => {
  switch (action) {
    case 'claim':
      return {
        step: t`Claim`,
        loading: t`Claiming ${amount} ${symbol}`,
        success: t`Funds claimed successfully!`,
        error: t`Claim failed`,
        failure: stepFailureDetail.claim(symbol)
      };
    case 'prove':
      return {
        step: t`Prove`,
        loading: t`Proving the withdrawal of ${amount} USDS`,
        success: t`Withdrawal proven!`,
        error: t`Prove failed`,
        failure: t`The withdrawal hasn't been proven.`
      };
    case 'finalize':
      return {
        step: t`Finalize`,
        loading: t`Finalizing the withdrawal of ${amount} USDS`,
        success: t`Funds received!`,
        error: t`Finalize failed`,
        failure: t`The withdrawal hasn't been finalized.`
      };
    case 'redeem':
      return {
        step: t`Redeem`,
        loading: t`Redeeming the deposit of ${amount} USDS`,
        success: t`Redeem sent!`,
        error: t`Redeem failed`,
        failure: t`The deposit hasn't been redeemed.`
      };
    case 'replay':
      if (withdrawal)
        return {
          step: t`Replay`,
          loading: t`Replaying the withdrawal of ${amount} USDS`,
          success: t`Replay sent!`,
          error: t`Replay failed`,
          failure: t`The withdrawal hasn't been replayed.`
        };
      return {
        step: t`Replay`,
        loading: t`Replaying the deposit of ${amount} USDS`,
        success: t`Replay sent!`,
        error: t`Replay failed`,
        failure: t`The deposit hasn't been replayed.`
      };
    case 'keepalive':
      return {
        step: t`Extend`,
        loading: t`Extending the redeem deadline of the deposit of ${amount} USDS`,
        success: t`Deadline extended!`,
        error: t`Extend failed`,
        failure: t`The deadline hasn't been extended.`
      };
    case 'convert':
      return {
        step: t`Convert to USDS`,
        ...convertToast(amount),
        failure: stepFailureDetail.convert('USDC')
      };
  }
};

// Where a card's callbacks go once they no longer own the modal.
const DETACHED: TxCallbacks = {
  onMutate: () => undefined,
  onStart: () => undefined,
  onSuccess: () => undefined,
  onError: () => undefined
};

const NO_CARDS: PendingBridge[] = [];

/** The latest Confirm's card, and how its run ends when the card reads the action landed first. */
type ChainWatch = { scope: string; bridgeId: string; check: (card: PendingBridge) => void };

/** `action` can be sent now by `account`: the next action, a keepalive of the ticket it redeems, or the recipient's convert. */
const launchable = (bridge: PendingBridge, action: PendingBridgeNextAction, account: string | undefined) =>
  action === 'keepalive'
    ? canLaunchKeepalive(bridge, Date.now())
    : action === 'convert'
      ? canConvert(bridge, account)
      : bridge.nextAction === action &&
        canLaunchAction(bridge) &&
        !claimsFromDestinationWallet(bridge, account);

/** A convert sells what the claim minted at most; the card offers no more than the wallet holds. */
const convertible = (bridge: PendingBridge, amount: bigint | undefined): amount is bigint =>
  amount !== undefined && amount > 0n && amount <= cctpBurnAmount(bridge.amount);

/**
 * The bridge's next destination action (claim, prove or finalize; Figma
 * 3574:64565): the modal opens straight on the "Confirm" wallet screen with
 * the amount hero and a single action. A wallet on another network is switched
 * first, as the modal confirms on open. The replay of an Ethereum to OP Stack
 * deposit and the redeem of an Ethereum to Arbitrum one send their real call
 * once prepared, as do the keepalive that extends that ticket's deadline, a
 * native withdrawal's prove, finalize and relay retry on Ethereum, and the
 * claim of a CCTP transfer to Ethereum (receive, then sell for USDS); the
 * other actions run on the mock executor until the route tickets add their
 * calls. `locked` is true while its
 * session is minimized; `canLaunch` is false when the action can't be sent or
 * its network can't be pinned or switched to, and `actionHint` says why when
 * the user has to act in the wallet (a Safe switches networks in Safe).
 * `launchIn` sends a card stored in another account's list (a CCTP bridge sent
 * to this wallet) and records the action there.
 */
export function useDestinationActionLaunch() {
  const {
    launch: launchModal,
    updateModalContent,
    txCallbacks,
    isModalOpen,
    txStatus,
    activeSessionId
  } = useTransaction();
  const sessionId = useId();
  const queryClient = useQueryClient();
  const chains = useChains();
  const isSafe = useIsSafeWallet();
  const isSafeApp = useIsSafeApp();
  const { batch, batchPending } = useBridgeBatch();
  const { scope, familyChainId } = usePendingScope();
  const { locked, restore } = useMinimizedSessionLock(sessionId);
  const { chainId: walletChainId, address } = useConnection();
  const { canSwitchChain, handleSwitchChain } = useNetworkSwitch();

  // The deposit whose recovery the legs build, and the card waiting on a network switch to launch.
  const [recovery, setRecovery] = useState<Recovery>();
  const [awaitingSwitch, setAwaitingSwitch] = useState<{
    card: PendingBridge;
    action?: PendingBridgeNextAction;
    /** A convert's USDC. */
    amount?: bigint;
    scope: string;
    chainId: number;
    /** The wallet's network when the switch was asked for. */
    from: number | undefined;
    launchId: number;
  }>();
  const launchedSwitchRef = useRef(awaitingSwitch);
  // Bumped on every launch: only the latest one's switch may open the modal.
  const launchIdRef = useRef(0);
  const legCallbacksRef = useRef<TxCallbacks>(txCallbacks);
  const launchedToastRef = useRef<{ loading: string; success: string; error: string }>(undefined);
  const claimRunRef = useRef<ClaimRun | undefined>(undefined);
  // The card and action the latest Confirm sends.
  const [run, setRun] = useState<{ scope: string; bridgeId: string; action: PendingBridgeNextAction }>();
  const chainWatchRef = useRef<ChainWatch | undefined>(undefined);
  // Per engine, the run waiting on a hash the card holds as sent: the card's chain read can drop it.
  const dropWatchesRef = useRef(new Map<Recovery['kind'], ChainWatch>());
  const claimLegRunsRef = useRef(new Map<string, ClaimRun>());
  const replay = recovery?.kind === 'replay' ? recovery : undefined;
  const redeem = recovery?.kind === 'redeem' ? recovery : undefined;
  const claim = recovery?.kind === 'cctp-claim' ? recovery : undefined;
  const convert = recovery?.kind === 'cctp-convert' ? recovery : undefined;
  const withdrawal = recovery?.kind === 'withdrawal' ? recovery : undefined;
  const replayLegs = useOpStackReplayLegs({
    enabled: !!replay && walletChainId === replay.chainId,
    network: replay?.network,
    routeData: replay?.routeData,
    chainId: replay?.chainId,
    getCallbacks: () => legCallbacksRef.current
  });
  const redeemLegs = useArbitrumRedeemLegs({
    action: redeem?.action,
    enabled: !!redeem && walletChainId === redeem.chainId,
    routeData: redeem?.routeData,
    chainId: redeem?.chainId,
    account: address,
    getCallbacks: () => legCallbacksRef.current
  });
  const claimLegs = useCctpClaimLegs({
    enabled: !!claim && walletChainId === claim.chainId,
    routeData: claim?.routeData,
    chainId: claim?.chainId,
    account: address,
    isSafeApp,
    batch,
    batchPending,
    // A sale that mines after a reload must still be read before a convert is offered.
    onLegSent: (hash, variables, context) => {
      if (variables.functionName === CCTP_CLAIM_FUNCTION || !isClaimRun(context) || context.safe) return;
      claimLegRunsRef.current.set(hash, context);
      pendingBridgeStore.update(context.scope, context.bridgeId, current =>
        recordNextLeg(current, 'claim', hash, Date.now())
      );
    },
    onLegFailed: hash => {
      const run = claimLegRunsRef.current.get(hash);
      if (!run) return;
      claimLegRunsRef.current.delete(hash);
      pendingBridgeStore.update(run.scope, run.bridgeId, current => forgetNextLeg(current, hash));
    },
    // A convert of the card sells the same USDC: it refuses while this sale may still be signed.
    onLegPrompt: (variables, context) =>
      variables.functionName === CCTP_CONVERT_FUNCTION && isClaimRun(context)
        ? openClaimedSale(context.scope, context.bridgeId)
        : undefined,
    // Each mined leg goes to the run that prompted it, which confirms the claim from its receive's receipt.
    onLegMined: (leg, context) => {
      if (isClaimRun(context)) context.onLegMined?.(leg);
    },
    onCallsSent: recordBundleSent('claim'),
    getCallbacks: () => legCallbacksRef.current
  });
  const convertLegs = useCctpConvertLegs({
    enabled: !!convert && walletChainId === convert.chainId,
    scope: convert?.scope,
    bridgeId: convert?.bridgeId,
    amount: convert?.amount,
    chainId: convert?.chainId,
    account: address,
    isSafeApp,
    batch,
    batchPending,
    onCallsSent: recordBundleSent('convert'),
    getCallbacks: () => legCallbacksRef.current
  });
  const withdrawalLegs = useNativeWithdrawalActionLegs({
    action: withdrawal?.action,
    enabled: !!withdrawal && walletChainId === withdrawal.chainId,
    network: withdrawal?.network,
    bridge: withdrawal?.bridge,
    account: address,
    chainId: withdrawal?.chainId,
    getCallbacks: () => legCallbacksRef.current,
    onRelayFailed: () =>
      updateModalContent(sessionId, {
        toast: {
          ...launchedToastRef.current,
          success: t`Withdrawal finalized. Replay it to receive your USDS.`
        }
      })
  });
  const legs = claim
    ? claimLegs
    : convert
      ? convertLegs
      : redeem
        ? redeemLegs
        : withdrawal
          ? withdrawalLegs
          : replayLegs;
  const resetReplay = replayLegs.reset;
  const resetWithdrawal = withdrawalLegs.reset;
  const resetRedeem = redeemLegs.reset;
  const resetClaim = claimLegs.reset;
  const resetConvert = convertLegs.reset;
  // The engine of each recovery kind, to drop a run the card's chain read ended.
  const enginesRef = useRef<Record<Recovery['kind'], { release: () => void; detached: boolean }>>(undefined);
  useLayoutEffect(() => {
    enginesRef.current = {
      replay: replayLegs,
      redeem: redeemLegs,
      'cctp-claim': claimLegs,
      'cctp-convert': convertLegs,
      withdrawal: withdrawalLegs
    };
  });
  const { dropCheck: dropClaimCheck } = claimLegs;
  const { dropCheck: dropConvertCheck } = convertLegs;
  // A close while the claim or convert still checks the chain must not open the wallet behind the modal.
  useEffect(() => {
    if (isModalOpen) return;
    dropClaimCheck();
    dropConvertCheck();
  }, [isModalOpen, dropClaimCheck, dropConvertCheck]);
  const cctp = claim ?? convert;
  const cctpLegs = claim ? claimLegs : convertLegs;
  // A CCTP claim or convert signs one step per call: the receive, the approve when short and the sale for USDS.
  const cctpSteps = useMemo<TransactionStep[]>(
    () =>
      convert
        ? convertSteps(cctpLegs.calls)
        : cctpLegs.calls.flatMap(call =>
            (call as { functionName?: string }).functionName === CCTP_CLAIM_FUNCTION
              ? [{ label: t`Claim`, tokenSymbol: 'USDC', failureDetail: stepFailureDetail.claim('USDC') }]
              : convertSteps([call])
          ),
    [cctpLegs.calls, convert]
  );
  const cctpBundled = cctpLegs.isBatch;
  const convertReview = useMemo(
    () =>
      convert && (
        <CctpConvertReview
          amount={convert.amount}
          bridged={convert.bridged}
          chainId={convert.chainId}
          calls={convertLegs.calls}
          isBatch={convertLegs.isBatch}
        />
      ),
    [convert, convertLegs.calls, convertLegs.isBatch]
  );
  // The claim's or convert's calls are built after its modal opens; the convert's review prices them.
  useEffect(() => {
    if (!cctp || !isModalOpen || txStatus !== TxStatus.IDLE || cctpSteps.length === 0) return;
    updateModalContent(sessionId, {
      steps: cctpSteps,
      bundled: cctpBundled,
      ...(convertReview && { transactionContent: convertReview })
    });
  }, [cctp, isModalOpen, txStatus, cctpSteps, cctpBundled, convertReview, sessionId, updateModalContent]);
  // Confirm ran before the recovery was prepared: it is sent once it is.
  const { send: sendWhenPrepared, cancel: cancelSend } = useSendWhenPrepared({
    ready: legs.ready,
    error: legs.error,
    isModalOpen,
    execute: () => (claim ? claimLegs.execute(claimRunRef.current) : legs.execute()),
    onError: error => legCallbacksRef.current.onError(error, '')
  });
  // A failed recovery is built afresh on the next launch, so a stale simulation error isn't reported again.
  useResetUnfinishedRunOnClose(
    useCallback(() => {
      cancelSend();
      setRecovery(undefined);
    }, [cancelSend])
  );

  const callbacksRef = useRef(txCallbacks);
  const newTracker = useBridgeTrackerFactory();
  // What the modal's analytics report: the latest Confirm's run.
  const trackerRef = useRef<BridgeTracker | undefined>(undefined);
  // The account Confirm sends from: a convert is the recipient's only.
  const addressRef = useRef(address);
  // The Confirm whose callbacks may still reach the modal; none once the modal closes.
  const modalOwnerRef = useRef<TxCallbacks | undefined>(undefined);
  const claimClientRef = useRef(claimLegs.client);
  const config = useConfig();
  const configRef = useRef(config);
  useLayoutEffect(() => {
    callbacksRef.current = txCallbacks;
    addressRef.current = address;
    claimClientRef.current = claimLegs.client;
    configRef.current = config;
    if (!isModalOpen) modalOwnerRef.current = undefined;
  });

  const pinChainId = useCallback(
    (bridge: PendingBridge) =>
      guardChainId({ network: bridge.to, familyChainId, chainIds: chains.map(chain => chain.id) }),
    [familyChainId, chains]
  );

  const canLaunch = useCallback(
    (bridge: PendingBridge, action = bridge.nextAction) => {
      const pinned = pinChainId(bridge);
      return (
        !!action &&
        launchable(bridge, action, address) &&
        pinned !== undefined &&
        (walletChainId === pinned || canSwitchChain)
      );
    },
    [pinChainId, walletChainId, canSwitchChain, address]
  );

  const actionHint = useCallback(
    (bridge: PendingBridge, action?: 'convert'): DestinationActionHint | undefined => {
      if (action === 'convert') {
        const sent = bridge.actions.find(done => done.status === 'sent' && done.action === 'convert');
        if (sent) return sent.safe ? { kind: 'safe-executing' } : { kind: 'action-sent', network: bridge.to };
        const pinned = pinChainId(bridge);
        if (canLaunchConvert(bridge) && pinned !== undefined && walletChainId !== pinned && !canSwitchChain)
          return { kind: 'switch-network', network: bridge.to, safe: isSafe };
        return undefined;
      }
      // A Safe action queued before the bridge settled keeps the card until it executes.
      if (isSettled(bridge))
        return bridge.actions.some(done => done.status === 'sent' && done.safe && done.action !== 'convert')
          ? { kind: 'safe-executing' }
          : undefined;
      if (!showsActionButton(bridge) || claimsFromDestinationWallet(bridge, address)) return undefined;
      // The keepalive is sent from the redeem's card too.
      const sent = bridge.actions.find(
        done => done.status === 'sent' && (done.action === bridge.nextAction || done.action === 'keepalive')
      );
      if (sent) return sent.safe ? { kind: 'safe-executing' } : { kind: 'action-sent', network: bridge.to };
      const pinned = pinChainId(bridge);
      if (canLaunchAction(bridge) && pinned !== undefined && walletChainId !== pinned && !canSwitchChain)
        return { kind: 'switch-network', network: bridge.to, safe: isSafe };
      return undefined;
    },
    [pinChainId, walletChainId, canSwitchChain, isSafe, address]
  );

  type LaunchIn = (
    scope: string,
    card: PendingBridge,
    requested?: PendingBridgeNextAction,
    convertAmount?: bigint
  ) => void;
  // A Confirm hands over to the latest launchIn, never the one its modal was opened with.
  const launchInRef = useRef<LaunchIn>(() => undefined);
  // The card's scope, read where it was clicked: a switch to an L2 fork moves the dev scope.
  const launchIn = useCallback<LaunchIn>(
    (scope, card, requested, convertAmount) => {
      const launchId = ++launchIdRef.current;
      // The card can predate a broadcast; the store has the sent action.
      const bridge = pendingBridgeStore.getSnapshot(scope).find(entry => entry.id === card.id);
      const action = requested ?? bridge?.nextAction;
      if (!bridge || !action || !launchable(bridge, action, address)) return;
      const isConvert = action === 'convert';
      if (isConvert && !convertible(bridge, convertAmount)) return;
      // A claim-only bridge's claim leaves its USDC as USDC.
      const symbol = isConvert || (action === 'claim' && isCctpClaimOnly(bridge.routeData)) ? 'USDC' : 'USDS';
      const amount = isConvert
        ? formatBigInt(convertAmount!, { unit: 6, minDecimals: 2, maxDecimals: 2 })
        : formatExactUsds(bridgedAmount(bridge.amount, bridge.routeKind));
      const copy = actionCopy(
        action,
        amount,
        symbol,
        bridge.to === 'ethereum' && bridge.routeKind === 'native'
      );
      const pinnedChainId = pinChainId(bridge);
      if (pinnedChainId === undefined) return;
      if (walletChainId !== pinnedChainId) {
        handleSwitchChain({
          chainId: pinnedChainId,
          onSuccess: () =>
            setAwaitingSwitch({
              card,
              action: requested,
              amount: convertAmount,
              scope,
              chainId: pinnedChainId,
              from: walletChainId,
              launchId
            })
        });
        return;
      }
      const nextRecovery = recoveryOf(scope, bridge, action, pinnedChainId, convertAmount);
      if (nextRecovery) {
        resetReplay();
        resetRedeem();
        resetWithdrawal();
        resetClaim();
        resetConvert();
        cancelSend();
        setRecovery(nextRecovery);
      }
      launchedToastRef.current = { loading: copy.loading, success: copy.success, error: copy.error };
      trackerRef.current = undefined;
      const eventContext = bridgeEventContext({
        kind: bridge.routeKind,
        from: bridge.from,
        to: bridge.to,
        token: symbol,
        amount: isConvert
          ? Number(formatUnits(convertAmount!, 6))
          : usdsToNumber(bridgedAmount(bridge.amount, bridge.routeKind))
      });
      // A new modal isn't the last Confirm's run until its own Confirm.
      setRun(undefined);
      launchModal({
        ...(nextRecovery?.kind === 'cctp-convert'
          ? cctpConvertModal({
              amount: nextRecovery.amount,
              bridged: nextRecovery.bridged,
              chainId: pinnedChainId
            })
          : {
              title: t`Confirm`,
              skipReview: true,
              transactionScreenContent: (
                <TransactionAmountHero
                  label={t`Amount`}
                  amount={amount}
                  symbol={symbol}
                  dataTestId={isConvert ? 'bridge-convert-amount' : 'bridge-claim-amount'}
                />
              ),
              steps: [{ label: copy.step, tokenSymbol: symbol, failureDetail: copy.failure }]
            }),
        toast: launchedToastRef.current,
        analytics: bridgeTransactionAnalytics(eventContext, action, () => trackerRef.current),
        onConfirm: () => {
          // Retry calls onConfirm again; an action already sent must not go out twice.
          const current = pendingBridgeStore.getSnapshot(scope).find(entry => entry.id === bridge.id);
          const refuse = (message = 'This action was already sent.') =>
            callbacksRef.current.onError(new TransactionRefusedError(message, { final: true }));
          if (!current || !launchable(current, action, addressRef.current)) {
            // A claim whose receive mined but whose sale didn't: Try again converts what it left (Q17).
            const account = addressRef.current;
            const client = claimClientRef.current;
            if (
              current &&
              action === 'claim' &&
              account &&
              client &&
              launchable(current, 'convert', account)
            ) {
              readCctpConvertOffer({ client, bridge: current, account }).then(
                offer => {
                  if (launchIdRef.current !== launchId || !modalOwnerRef.current) return;
                  if (offer === undefined)
                    refuse("There's no USDC from this bridge left in this wallet to convert.");
                  else launchInRef.current(scope, current, 'convert', offer);
                },
                error => {
                  if (launchIdRef.current === launchId && modalOwnerRef.current)
                    callbacksRef.current.onError(
                      error instanceof Error ? error : new Error(String(error)),
                      ''
                    );
                }
              );
              return;
            }
            refuse();
            return;
          }
          const readBundle = () =>
            pendingBridgeStore
              .getSnapshot(scope)
              .find(entry => entry.id === bridge.id)
              ?.actions.findLast(sent => sent.action === action && sent.status === 'sent' && sent.bundle)
              ?.txHash;
          const tracker = newTracker({
            context: eventContext,
            chainId: pinnedChainId,
            mainAction: action,
            swapFunction: action === 'claim' ? CCTP_CONVERT_FUNCTION : undefined,
            swapTokens: action === 'claim' || isConvert ? { token_in: 'USDC', token_out: 'USDS' } : undefined,
            includesSwap: action === 'claim' && !isCctpClaimOnly(bridge.routeData),
            isSafe,
            bridgeId: bridge.id,
            sourceTxHash: bridge.txHash,
            readBundleId: readBundle
          });
          trackerRef.current = tracker;
          const record =
            (change: (current: PendingBridge, txHash: string) => PendingBridge) => (txHash: string) =>
              pendingBridgeStore.update(scope, bridge.id, current => change(current, txHash));
          // Once another Confirm took over or the modal closed, a late prompt is recorded on the card but leaves the modal alone.
          const recorded = withActionRecording(
            () => (!nextRecovery || modalOwnerRef.current === callbacks ? callbacksRef.current : DETACHED),
            {
              // A Safe reports its Safe tx hash here; the tracker settles it if this flow can't.
              onSent: record((current, txHash) =>
                recordActionSent(current, { action, txHash, at: Date.now(), ...(isSafe && { safe: true }) })
              ),
              onConfirmed: (txHash, bundleTxHashes, bundle) => {
                const others = bundleTxHashes?.filter(hash => hash !== txHash);
                pendingBridgeStore.update(scope, bridge.id, current =>
                  recordAction(current, {
                    action,
                    txHash,
                    at: Date.now(),
                    ...(others?.length && { bundleTxHashes: others })
                  })
                );
                if (bundle) tracker.recordBundleMined(txHash);
                // Read the card now: a prove's new ETA would otherwise wait for the next poll.
                void queryClient.invalidateQueries({ queryKey: ['bridge-progress', scope, bridge.id] });
                // A settled bridge leaves the tracker once this confirms, so nothing else refreshes these.
                void queryClient.invalidateQueries({ predicate: readsBalanceOn(pinnedChainId) });
              },
              onReverted: record(dropSentAction),
              // A claim's sale and a convert's approve never record or undo the action itself.
              actionFunctionName:
                nextRecovery?.kind === 'cctp-claim'
                  ? CCTP_CLAIM_FUNCTION
                  : nextRecovery?.kind === 'cctp-convert'
                    ? CCTP_CONVERT_FUNCTION
                    : undefined,
              confirmOnNextLeg: !isSafe,
              readBundle
            }
          );
          // A CCTP card leaves once its USDS is delivered (Figma 78, 97): a claim only after its sale or a bundle, else it stays to offer the convert.
          let soldUsdc = nextRecovery?.kind === 'cctp-convert';
          const deliversUsds = nextRecovery?.kind === 'cctp-claim' || nextRecovery?.kind === 'cctp-convert';
          let claimedToast = false;
          const tracked: TxCallbacks = tracker.wrap(
            deliversUsds
              ? {
                  ...recorded,
                  onMutate: variables => {
                    if (nextRecovery.kind === 'cctp-claim') {
                      const functionName = variables?.functionName;
                      soldUsdc = functionName !== CCTP_CLAIM_FUNCTION;
                      // A leg after the claim goes out once the claim mined (not a Safe's): a failure from here leaves the USDC claimed.
                      if (
                        !isSafe &&
                        !claimedToast &&
                        functionName !== undefined &&
                        functionName !== CCTP_CLAIM_FUNCTION &&
                        modalOwnerRef.current === callbacks
                      ) {
                        claimedToast = true;
                        updateModalContent(sessionId, {
                          toast: {
                            ...launchedToastRef.current!,
                            error: t`USDC claimed, not converted to USDS`
                          }
                        });
                      }
                    }
                    recorded.onMutate(variables);
                  },
                  onSuccess: (...settled) => {
                    recorded.onSuccess(...settled);
                    if (soldUsdc) pendingBridgeStore.close(scope, bridge.id);
                  }
                }
              : recorded
          );
          // A wallet can hand back a hash that never mines while the action still lands (MetaMask Mobile): the card's chain read ends the run then.
          let awaitingReceipt = false;
          let ended = false;
          // The wallet's last hash, and whether the card holds it as sent.
          let sentHash: string | undefined;
          let heldAsSent = false;
          let saleReadAt = -Infinity;
          // Pinned to the claim's chain now: the claim's reader follows whatever the modal shows next.
          const saleClient = nextRecovery?.kind === 'cctp-claim' ? claimClientRef.current : undefined;
          const callbacks: TxCallbacks = {
            ...tracked,
            onMutate: variables => {
              awaitingReceipt = false;
              // The engine sends this run now: an older run's watch no longer speaks for it.
              if (nextRecovery && dropWatchesRef.current.get(nextRecovery.kind) !== dropWatch)
                dropWatchesRef.current.delete(nextRecovery.kind);
              tracked.onMutate(variables);
            },
            onStart: hash => {
              awaitingReceipt = !!hash;
              sentHash = hash || undefined;
              heldAsSent = false;
              // Watched before the card records the hash, to see it held.
              if (sentHash && nextRecovery && !isSafe)
                dropWatchesRef.current.set(nextRecovery.kind, dropWatch);
              tracked.onStart(hash);
            },
            onSuccess: (...settled) => {
              end();
              tracked.onSuccess(...settled);
            },
            onError: (...failed) => {
              end();
              tracked.onError(...failed);
            }
          };
          function end() {
            ended = true;
            if (nextRecovery && dropWatchesRef.current.get(nextRecovery.kind) === dropWatch)
              dropWatchesRef.current.delete(nextRecovery.kind);
          }
          const claimOnly = action === 'claim' && isCctpClaimOnly(bridge.routeData);
          chainWatchRef.current = {
            scope,
            bridgeId: bridge.id,
            check: card => {
              if (ended || !awaitingReceipt || modalOwnerRef.current !== callbacks) return;
              if (actionLandedOnChain(card, action, claimOnly)) endLanded(card);
            }
          };
          // Only while the engine still holds this run's send: a later run's check or prompt goes on.
          const releaseEngine = () => {
            const engine = nextRecovery && enginesRef.current?.[nextRecovery.kind];
            if (engine && (legCallbacksRef.current === callbacks || engine.detached)) engine.release();
          };
          const endLanded = (card: PendingBridge) => {
            if (action === 'finalize' && card.nextAction === 'replay' && modalOwnerRef.current === callbacks)
              updateModalContent(sessionId, {
                toast: {
                  ...launchedToastRef.current!,
                  success: t`Withdrawal finalized. Replay it to receive your USDS.`
                }
              });
            // Its engine still waits on the hash: kept, it would send this run's call under the next Confirm.
            releaseEngine();
            tracker.recordSettledOnChain();
            // No receipt reaches onConfirmed, which refreshes these on a normal success.
            void queryClient.invalidateQueries({ predicate: readsBalanceOn(pinnedChainId) });
            callbacks.onSuccess();
          };
          // A hash its chain never saw waits forever in the engine, which refuses every send: once the card's read drops it, the run ends.
          const dropWatch: ChainWatch = {
            scope,
            bridgeId: bridge.id,
            check: card => {
              if (ended || !awaitingReceipt || !sentHash || !nextRecovery) return;
              // Landed, under this hash or another: ended as a success, quietly once the modal moved on.
              if (actionLandedOnChain(card, action, claimOnly)) return endLanded(card);
              const held = card.actions.find(entry => entry.txHash === sentHash);
              if (held) {
                heldAsSent = held.status === 'sent' && !held.bundle;
                return;
              }
              // A claim's sale is held on the claim it follows, which the tracker no longer reads.
              const claimed =
                nextRecovery.kind === 'cctp-claim'
                  ? card.actions.find(
                      (entry): entry is PendingBridgeAction & { nextLegTxHash: string } =>
                        entry.nextLegTxHash === sentHash
                    )
                  : undefined;
              if (claimed) return readSale(claimed);
              if (heldAsSent) endUnlessMined();
            }
          };
          // The card's read drops a reverted hash too: a receipt is left for the engine to report as a revert.
          const endUnlessMined = () => {
            heldAsSent = false;
            const hash = sentHash;
            // Read on the action's own chain, pinned at Confirm.
            const client =
              nextRecovery && getPublicClient(configRef.current, { chainId: nextRecovery.chainId });
            if (!client || !hash) return endDropped();
            client.getTransactionReceipt({ hash: hash as Hex }).then(
              () => undefined,
              // No receipt, or a failed read, ends the run as before: the Retry is offered either way.
              () => {
                if (!ended && awaitingReceipt && sentHash === hash) endDropped();
              }
            );
          };
          const endDropped = () => {
            releaseEngine();
            // The chain's silence isn't proof the wallet never broadcast it.
            callbacks.onError(
              new TransactionRefusedError(
                t`We couldn't find this transaction on the network. Check your wallet before trying again.`
              ),
              sentHash
            );
          };
          // Asked once a minute at most, after the convert offer's own wait.
          const readSale = (claimed: PendingBridgeAction & { nextLegTxHash: string }) => {
            const now = Date.now();
            if (!saleClient || now - (claimed.nextLegAt ?? claimed.at) < CLAIM_LEG_DROPPED_MS) return;
            if (now - saleReadAt < 60_000) return;
            saleReadAt = now;
            const sale = sentHash;
            void readNextLeg(saleClient, claimed, now).then(
              receipt => {
                // A leg's prompt opened meanwhile: the engine is sending again.
                if (receipt === undefined && !ended && awaitingReceipt && sentHash === sale) endDropped();
              },
              () => undefined
            );
          };
          setRun({ scope, bridgeId: bridge.id, action });
          if (!nextRecovery) {
            void runMockLegs([action], () => callbacks);
            return;
          }
          legCallbacksRef.current = callbacks;
          modalOwnerRef.current = callbacks;
          // A Safe's legs report Safe tx hashes, and its claim confirms only with its last leg.
          claimRunRef.current =
            nextRecovery?.kind === 'cctp-claim'
              ? {
                  scope,
                  bridgeId: bridge.id,
                  ...(isSafe ? { safe: true } : { onLegMined: recorded.onLegMined })
                }
              : undefined;
          sendWhenPrepared();
        },
        sessionId,
        usdValue: isConvert ? Number(formatUnits(convertAmount!, 6)) : usdsToNumber(bridge.amount),
        // Destination actions run on the destination network.
        supportedChainIds: [pinnedChainId],
        chainGuardReason: 'launch-chain'
      });
    },
    [
      launchModal,
      updateModalContent,
      sessionId,
      queryClient,
      pinChainId,
      isSafe,
      walletChainId,
      address,
      handleSwitchChain,
      resetReplay,
      resetRedeem,
      resetWithdrawal,
      resetClaim,
      resetConvert,
      cancelSend,
      sendWhenPrepared,
      newTracker
    ]
  );
  useLayoutEffect(() => {
    launchInRef.current = launchIn;
  });

  const launch = useCallback(
    (card: PendingBridge, action?: PendingBridgeNextAction, convertAmount?: bigint) => {
      if (scope) launchIn(scope, card, action, convertAmount);
    },
    [launchIn, scope]
  );

  // Launched once the wallet reports the switched network, so the modal's chain guard reads it on open.
  useEffect(() => {
    if (
      !awaitingSwitch ||
      launchedSwitchRef.current === awaitingSwitch ||
      awaitingSwitch.launchId !== launchIdRef.current
    )
      return;
    // The wallet went elsewhere: the switch was abandoned and never opens the modal.
    if (
      walletChainId !== undefined &&
      walletChainId !== awaitingSwitch.chainId &&
      walletChainId !== awaitingSwitch.from
    ) {
      launchedSwitchRef.current = awaitingSwitch;
      return;
    }
    if (walletChainId !== awaitingSwitch.chainId) return;
    launchedSwitchRef.current = awaitingSwitch;
    launchIn(awaitingSwitch.scope, awaitingSwitch.card, awaitingSwitch.action, awaitingSwitch.amount);
  }, [awaitingSwitch, walletChainId, launchIn]);

  // The card's chain read can end a run whose wallet never confirmed its hash.
  const watchScope = run?.scope;
  const getRunCards = useCallback(
    () => (watchScope ? pendingBridgeStore.getSnapshot(watchScope) : NO_CARDS),
    [watchScope]
  );
  const runCards = useSyncExternalStore(pendingBridgeStore.subscribe, getRunCards);
  useEffect(() => {
    const watch = chainWatchRef.current;
    if (!watch || watch.scope !== watchScope) return;
    const card = runCards.find(entry => entry.id === watch.bridgeId);
    if (card) watch.check(card);
  }, [runCards, watchScope]);

  // A dropped hash ends its run even after another Confirm took the modal, as its engine refuses every send until then.
  useEffect(() => {
    const checkAll = () => {
      for (const watch of [...dropWatchesRef.current.values()]) {
        const card = pendingBridgeStore.getSnapshot(watch.scope).find(entry => entry.id === watch.bridgeId);
        if (card) watch.check(card);
      }
    };
    const unsubscribe = pendingBridgeStore.subscribe(checkAll);
    // Nothing writes a claimed card, so a claim's sale is checked each minute too.
    const timer = setInterval(checkAll, 60_000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, []);

  // A claim is in flight from Confirm until its run ends, its sale included: the card isn't claimed before.
  const claiming =
    run?.action === 'claim' &&
    activeSessionId === sessionId &&
    (txStatus === TxStatus.INITIALIZED || txStatus === TxStatus.LOADING)
      ? { scope: run.scope, bridgeId: run.bridgeId }
      : undefined;

  return { launch, launchIn, canLaunch, actionHint, locked, restore, claiming };
}
