import { type Config, useSendCalls, useWaitForCallsStatus } from 'wagmi';
import { BatchTransactionFlowHook, UseSendBatchTransactionFlowParameters } from '../hooks';
import { useCallback, useEffect, useEffectEvent, useRef } from 'react';
import type { Call } from 'viem';
import {
  BaseError,
  InvalidParamsRpcError,
  MethodNotFoundRpcError,
  MethodNotSupportedRpcError,
  ResourceNotFoundRpcError,
  UnknownBundleIdError,
  UnsupportedProviderMethodError,
  WaitForCallsStatusTimeoutError
} from 'viem';
import { useIsBatchSupported } from './useIsBatchSupported';
import { useSimulateBatch } from './useSimulateBatch';
import { decodeRevert } from '@/lib/revertMessages/decodeRevert';

/** Ceiling on the gap between status polls while the wallet keeps erroring. */
const MAX_STATUS_RETRY_DELAY_MS = 30_000;
// Errors after which polling can never succeed: the method unsupported (4200,
// -32601, -32004) or the bundle id unknown (5730, and the -32602 / -32001 some
// wallets answer with instead). Not 4100 (unauthorized): a locked wallet can
// answer that and work again once unlocked.
const PERMANENT_STATUS_ERRORS = [
  UnsupportedProviderMethodError,
  MethodNotFoundRpcError,
  MethodNotSupportedRpcError,
  UnknownBundleIdError,
  InvalidParamsRpcError,
  ResourceNotFoundRpcError
];
const isPermanentStatusError = (error: unknown) =>
  error instanceof BaseError && error.walk(e => PERMANENT_STATUS_ERRORS.some(c => e instanceof c)) !== null;

/**
 * The wallet stopped reporting on a bundle it accepted: it forgot the id (a
 * restart, a re-established WalletConnect session) or can't report status at
 * all. The bundle may still have executed, so the modal must not offer to send
 * it again.
 */
export class TransactionOutcomeUnknownError extends Error {
  override name = 'TransactionOutcomeUnknownError' as const;
  constructor(cause: Error) {
    super('The wallet stopped reporting on a sent bundle; its outcome is unknown.', { cause });
  }
}

/** A bundle that settled as failed, with the receipts the wallet reported: a leg may have mined anyway. */
export class BatchFailedError extends Error {
  constructor(
    readonly receipts: readonly {
      status: 'success' | 'reverted';
      transactionHash: `0x${string}`;
      blockNumber: bigint;
      logs: readonly { address: `0x${string}`; data: `0x${string}`; topics: readonly `0x${string}`[] }[];
    }[] = []
  ) {
    super('ERROR: Batch transaction failed');
  }
}

export function useSendBatchTransactionFlow<const calls extends readonly unknown[], config extends Config>(
  parameters: UseSendBatchTransactionFlowParameters<calls, config>
): BatchTransactionFlowHook {
  const {
    enabled,
    simulateEnabled = enabled,
    onMutate = () => null,
    onSuccess = () => null,
    onError = () => null,
    onStart = () => null,
    onCallsSent,
    ...sendCallsParameters
  } = parameters;

  // Check if wallet supports batch transactions
  const {
    data: batchSupported,
    isLoading: isLoadingCapabilities,
    error: capabilitiesError
  } = useIsBatchSupported();

  // Prepare-time simulation of the whole bundle — the batch counterpart of the per-call
  // `useSimulateContract` the sequential flow gates on. Nothing goes to the wallet unless
  // it ran clean (APP-537).
  const simulation = useSimulateBatch({
    calls: parameters.calls as readonly Call[],
    chainId: parameters.chainId,
    enabled: simulateEnabled
  });

  // Set by a reset() that found the bundle out (the modal closed mid-send):
  // it settles and reports, then the send clears. The send stays loading
  // meanwhile, so no second bundle can overlap it: a replaced send still fires
  // the mutation's callbacks when it settles.
  const detachedRef = useRef<{ onCleared?: () => void } | null>(null);
  // The bundle last reported. A refetch of a settled status query (window
  // focus, an invalidation) hands the effect a new error or data object for a
  // bundle already reported. An unknown outcome stays open: a later answer
  // from the wallet is the real one. Cleared per send, since a wallet may
  // derive the id from the calls (wagmi's mock does), so a repeat send can
  // reuse it.
  const settledRef = useRef<{ id: string; unknown: boolean } | undefined>(undefined);

  // Initiate hook to send the batch transaction
  const {
    sendCalls,
    error: sendError,
    data: mutationData,
    isPending: isSendPending,
    reset: resetSendCalls
  } = useSendCalls({
    mutation: {
      // Bundled sendCalls have no single functionName — no leg to discriminate.
      onMutate: () => {
        settledRef.current = undefined;
        onMutate?.();
      },
      onSuccess: data => {
        onCallsSent?.(data.id);
        if (onStart) {
          onStart(undefined);
        }
      },
      onError: (err: Error) => {
        if (onError) {
          onError(err, mutationData?.id);
        }
        if (detachedRef.current) finishDetached();
      }
    }
  });

  // Monitor tx, this is also compatible with Safe wallets. A timed-out or failed
  // poll is retried rather than reported, for as long as the bundle is watched:
  // it's with the wallet whatever the poll says (a Safe waits on co-signers for
  // as long as it takes), and reporting it put Retry on screen, which sends the
  // bundle a second time. Each attempt keeps viem's 60s timeout so a bundle
  // nobody watches any more stops being polled. A revert comes back in the
  // status (`failure`, or a reverted receipt), never as a poll error.
  const {
    isLoading: isMining,
    isSuccess,
    error: miningError,
    data
  } = useWaitForCallsStatus({
    id: mutationData?.id,
    query: {
      retry: (_count, error) => !isPermanentStatusError(error),
      retryDelay: (attempt, error) =>
        error instanceof WaitForCallsStatusTimeoutError
          ? 0
          : Math.min(1000 * 2 ** attempt, MAX_STATUS_RETRY_DELAY_MS)
    }
  });

  const finishDetached = useCallback(() => {
    const onCleared = detachedRef.current?.onCleared;
    detachedRef.current = null;
    resetSendCalls();
    onCleared?.();
  }, [resetSendCalls]);

  const sendInFlightRef = useRef(false);
  const sendInFlight = isSendPending || (!!mutationData?.id && !isSuccess && !miningError);
  useEffect(() => {
    sendInFlightRef.current = sendInFlight;
  }, [sendInFlight]);
  const reset = useCallback(
    (onCleared?: () => void) => {
      if (sendInFlightRef.current) {
        detachedRef.current = { onCleared };
        return;
      }
      detachedRef.current = null;
      resetSendCalls();
      onCleared?.();
    },
    [resetSendCalls]
  );

  // The consumer's callbacks are read through effect events: the settle effect
  // must not re-run because a caller passed a new inline function.
  const emitSuccess = useEffectEvent((...settled: Parameters<typeof onSuccess>) => onSuccess(...settled));
  const emitError = useEffectEvent((err: Error, hash?: string) => onError(err, hash));
  useEffect(() => {
    const id = mutationData?.id;
    const settled = id !== undefined && settledRef.current?.id === id ? settledRef.current : undefined;
    if (id && (!settled || settled.unknown)) {
      // A wallet that runs the bundle as separate transactions can report the whole bundle as
      // a success with a reverted leg among its receipts (Ambire on an EOA, APP-637).
      const revertedReceipt = data?.receipts?.find(receipt => receipt.status === 'reverted');
      if (isSuccess && (revertedReceipt || data.status === 'failure')) {
        emitError(new BatchFailedError(data.receipts ?? []), revertedReceipt?.transactionHash);
      } else if (isSuccess && data.status === 'success') {
        // A non-atomic bundle can land across blocks; the history refresh waits for the last.
        const blockNumbers = (data.receipts ?? []).map(receipt => receipt.blockNumber);
        const hash = data.receipts?.[0]?.transactionHash;
        const blockNumber =
          blockNumbers.length > 0 ? blockNumbers.reduce((a, b) => (b > a ? b : a)) : undefined;
        const txHashes = (data.receipts ?? []).map(receipt => receipt.transactionHash);
        // Ran as separate transactions: a call that landed apart from the first is in another receipt.
        if (txHashes.length > 1) emitSuccess(hash, blockNumber, txHashes);
        else emitSuccess(hash, blockNumber);
      } else if (miningError && !settled) {
        // Only a permanent status error ends the polling (see `retry` above).
        emitError(new TransactionOutcomeUnknownError(miningError), data?.receipts?.[0]?.transactionHash);
      } else {
        return;
      }
      settledRef.current = { id, unknown: !isSuccess };
      if (detachedRef.current) finishDetached();
    }
  }, [isSuccess, miningError, mutationData?.id, data, finishDetached]);

  return {
    execute: () => {
      // Sanity checks before sending the transaction
      if (!enabled) {
        console.error(`ERROR: A batch transaction was triggered before the transaction was enabled.
          Contract calls: ${JSON.stringify(parameters.calls, (_, value) => (typeof value === 'bigint' ? value.toString() : value))}
          `);
      } else if (!batchSupported) {
        console.error(
          'ERROR: A batch transaction was triggered but it looks like the connected wallet does not support it'
        );
      } else if (parameters.calls.length < 2) {
        console.error(
          'ERROR: You are attempting to send a single transaction as a batch transaction. It may be more gas efficient to send the transaction individually'
        );
      } else if (parameters.calls.some(call => !(call as { to?: unknown }).to)) {
        // Cross-chain-calldata backstop (APP-528): a batch is sent WITHOUT
        // per-call simulation (unlike the sequential flow), so a target address
        // that resolved to `undefined` — the shape a `Record<chainId, address>`
        // takes when read on a chain the product doesn't live on — would sail
        // straight into the wallet as a call to the zero address. Refuse it,
        // and report it through `onError` like any other failed send: the modal
        // has already advanced to its transaction screen by the time execute()
        // runs, so a silent refusal would leave it on an indefinite "Preparing"
        // loader with no way out — and nothing in Sentry. The provider's
        // onError lands the flow on ERROR (Back/Retry) and captures the error.
        // The modal's chain guard is the user-facing stop; this backstop
        // catches an address-map miss that reaches the engine anyway.
        const error = new Error(
          'A batch transaction has a call with no target address — refusing to send (likely a cross-chain address resolution miss).'
        );
        console.error(error);
        onError(error, undefined);
      } else if (!simulation.prepared) {
        // `prepared` only disables a button. This is the guarantee behind it: a bundle
        // that has not simulated clean never reaches `wallet_sendCalls`, whatever
        // called execute(). Reported like the backstop above, for the same reason.
        // Only the simulation's decoded revert rides along, for the failure screen —
        // not the error itself, whose cause chain carries the call's arguments (the
        // user's address among them) into Sentry.
        const error = Object.assign(
          new Error(
            simulation.error
              ? `Refusing to send a batch that failed simulation: ${simulation.error.message}`
              : 'Refusing to send a batch before its simulation has completed.'
          ),
          { revert: simulation.error ? decodeRevert(simulation.error) : undefined }
        );
        console.error(error);
        onError(error, undefined);
      } else {
        // Call is legit, proceed to send the transaction
        sendCalls(sendCallsParameters);
      }
    },
    data: data?.receipts?.[0]?.transactionHash,
    isLoading: isLoadingCapabilities || simulation.isLoading || isSendPending || isMining,
    prepared:
      !!batchSupported && !!enabled && !isLoadingCapabilities && !capabilitiesError && simulation.prepared,
    error: sendError || miningError || simulation.error,
    prepareError: simulation.error ?? null,
    currentCallIndex: 0,
    reset,
    batchUnavailable: simulation.structuralFailure
  };
}
