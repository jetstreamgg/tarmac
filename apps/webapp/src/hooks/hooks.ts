import { UseQueryOptions } from '@tanstack/react-query';
import {
  type WriteContractReturnType,
  type SimulateContractErrorType,
  type SendCallsParameters
} from 'wagmi/actions';
import {
  type Call,
  type Abi,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type TransactionReceipt
} from 'viem';
import type { Config, UseSimulateContractParameters } from 'wagmi';

export type ReadHook = {
  error: Error | null;
  isLoading: boolean;
  mutate: () => void;
  dataSources: DataSource[];
};

/*
 * Write contract flow hook
 */
export type WriteHook = {
  data: WriteContractReturnType | undefined;
  error: Error | null;
  isLoading: boolean;
  execute: () => void;
  retryPrepare: () => void;
  prepareError: Error | SimulateContractErrorType | null;
  prepared: boolean;
  /** The calls this hook will send — read-only, for estimating the flow's network fee. */
  calls?: Call[];
  /** Always false: a single contract write is never bundled. Present so flow results are uniform. */
  isBatch?: boolean;
};

/**
 * Variables wagmi hands to the write mutation's onMutate. Sequential legs carry
 * the functionName being signed (used to discriminate approve legs in analytics);
 * batched sendCalls carry none.
 */
export type TxMutateVariables = { functionName?: string };

export type WriteHookParams = {
  onMutate?: (variables?: TxMutateVariables) => void;
  onStart?: (hash: string) => void;
  onSuccess?: (hash: string, blockNumber?: bigint) => void;
  onError?: (error: Error, hash: string) => void;
  enabled?: boolean;
  gas?: bigint;
};

export type UseWriteContractFlowParameters<
  abi extends Abi | readonly unknown[] = Abi,
  functionName extends ContractFunctionName<abi, 'nonpayable' | 'payable'> = ContractFunctionName<
    abi,
    'nonpayable' | 'payable'
  >,
  args extends ContractFunctionArgs<abi, 'nonpayable' | 'payable', functionName> = ContractFunctionArgs<
    abi,
    'nonpayable' | 'payable',
    functionName
  >,
  config extends Config = Config,
  chainId extends config['chains'][number]['id'] | undefined = undefined
> = UseSimulateContractParameters<abi, functionName, args, config, chainId> & {
  enabled: boolean;
  onMutate?: (variables?: TxMutateVariables) => void;
  onStart?: (hash: string) => void;
  onSuccess?: (hash: string, blockNumber?: bigint) => void;
  onError?: (error: Error, hash: string) => void;
};

/*
 * Send batch transaction flow hook
 */
export type BatchWriteHook = {
  /** The hash of the mined batch's first receipt; set once the batch has landed. */
  data?: WriteContractReturnType | undefined;
  error: Error | null;
  isLoading: boolean;
  prepared: boolean;
  execute: () => void;
  currentCallIndex: number;
  /**
   * Drops the run. A write still out (in the wallet or mining) is left to
   * settle and report first, and nothing after it is sent; `onCleared` runs
   * once the run is clear, immediately when nothing was out.
   */
  reset: (onCleared?: () => void) => void;
  /** The calls this hook will send — read-only, for estimating the flow's network fee. */
  calls?: Call[];
  /** Whether those calls will go out bundled, which changes what the flow costs. */
  isBatch?: boolean;
  /**
   * The calls `execute()` would send from here: the remainder of the sequence frozen at
   * the run's start while a sequential run is in progress (including paused after a
   * mined step), the live calls otherwise.
   * What the modal re-validates a deferred dispatch against.
   */
  nextCalls?: Call[];
};

export type BatchTransactionFlowHook = BatchWriteHook & {
  /**
   * The chain's RPC cannot simulate a bundle (it rejects the state override or the
   * method), so this flow can never become `prepared` — the router should send the
   * calls sequentially instead, where they are still validated one at a time.
   */
  batchUnavailable: boolean;
};

export type BatchWriteHookParams = {
  onMutate?: (variables?: TxMutateVariables) => void;
  onStart?: (hash: string | undefined) => void;
  onSuccess?: (hash: string | undefined, blockNumber?: bigint) => void;
  onError?: (error: Error, hash: string | undefined) => void;
  shouldUseBatch?: boolean;
  enabled?: boolean;
  gas?: bigint;
};

export type UseSendBatchTransactionFlowParameters<
  calls extends readonly unknown[],
  config extends Config = Config,
  chainId extends config['chains'][number]['id'] = config['chains'][number]['id']
> = SendCallsParameters<config, chainId, calls> & {
  enabled?: boolean;
  /**
   * Runs the prepare-time simulation independently of `enabled`, so it can start while
   * the wallet's capability probe is still deciding the route. Defaults to `enabled`.
   */
  simulateEnabled?: boolean;
  onMutate?: (variables?: TxMutateVariables) => void;
  onStart?: (hash: string | undefined) => void;
  /** `bundleTxHashes`: every receipt's hash, in order, when a wallet ran the bundle as several transactions. */
  onSuccess?: (hash: string | undefined, blockNumber?: bigint, bundleTxHashes?: string[]) => void;
  onError?: (error: Error, hash: string | undefined) => void;
  /** The wallet accepted the bundle, under its EIP-5792 id; called right before `onStart`. */
  onCallsSent?: (id: string) => void;
};

export type ReadHookParams<TData = unknown> = Omit<UseQueryOptions<TData>, 'queryKey' | 'queryFn'>;

export type DataSource = {
  href: string;
  title: string;
  onChain: boolean;
  trustLevel: TrustLevel;
};

export type TrustLevel = {
  level: 0 | 1 | 2;
  title: string;
  description: string;
};

export type UseTransactionFlowParameters = {
  calls: Call[];
  shouldUseBatch?: boolean;
  enabled?: boolean;
  onMutate?: (variables?: TxMutateVariables) => void;
  onStart?: (hash: string | undefined) => void;
  onSuccess?: (hash: string | undefined, blockNumber?: bigint) => void;
  onError?: (error: Error, hash: string | undefined) => void;
  chainId?: number;
};

/** A step of a sequential run that mined successfully. */
export type MinedLeg = {
  /** The step's position in the calls frozen at execute(). */
  index: number;
  /** The run's last step: `onReceipt` and `onSuccess` follow. */
  isLast: boolean;
  /** The hash that mined (a speed-up's, or the on-chain hash behind a Safe App's safeTxHash). */
  hash: string;
  /** The hash the wallet returned for the prompt. */
  sentHash: string;
  functionName?: string;
  receipt: TransactionReceipt;
};

export type UseSequentialTransactionFlowParameters = {
  /** A call's `gas` replaces the wallet's estimate, for a call whose estimate is known to be too low. */
  calls: (Call & { gas?: bigint })[];
  enabled?: boolean;
  onMutate?: (variables?: TxMutateVariables) => void;
  /** `variables` is the object `onMutate` got for the prompt that was signed, which may predate the run in flight. */
  onStart?: (hash: string, variables?: TxMutateVariables) => void;
  onSuccess?: (hash: string, blockNumber?: bigint) => void;
  /** The last call's receipt, right before `onSuccess`, for a caller that reads its logs. */
  onReceipt?: (receipt: TransactionReceipt) => void;
  /**
   * Each step with a successful receipt, once, before the next step is prompted (and, for
   * the last step, before `onReceipt`). `variables` is the object `onMutate` got for its prompt.
   */
  onLegMined?: (leg: MinedLeg, variables?: TxMutateVariables) => void;
  /** `variables` is set for a wallet error, as in `onStart`. */
  onError?: (error: Error, hash: string, variables?: TxMutateVariables) => void;
  chainId?: number;
  /** A repriced transaction (same call, new fee) is announced again at `onStart` and settles under its new hash. */
  failOnReplaced?: boolean;
};

export type SequentialTransactionHook = {
  error: Error | null;
  isLoading: boolean;
  execute: () => void;
  prepared: boolean;
  currentCallIndex: number;
  /**
   * Drops the run. A write still out (in the wallet or mining) is left to
   * settle and report first, and nothing after it is sent; `onCleared` runs
   * once the run is clear, immediately when nothing was out.
   */
  reset: (onCleared?: () => void) => void;
  /**
   * Drops the run once the caller read its outcome on chain, its receipt wait
   * included, and runs a pending reset's `onCleared`. A prompt still in the
   * wallet is detached as by `reset`.
   */
  release: () => void;
  /** A reset left a write out: its run's frozen calls are held until it settles. */
  detached: boolean;
  /** See `BatchWriteHook.nextCalls`. */
  nextCalls: Call[];
};
