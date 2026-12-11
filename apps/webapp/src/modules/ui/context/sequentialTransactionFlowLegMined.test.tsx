import { StrictMode, type ReactNode } from 'react';
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Call } from 'viem';
import type { MinedLeg, TxMutateVariables } from '@/hooks/hooks';

// APP-665: the sequential engine reports each mined step through `onLegMined`,
// in order, once, and only from a successful receipt. Callers that don't pass it
// must see exactly the callbacks and dispatches they saw before.

type Receipt = { blockNumber: bigint; status: 'success' | 'reverted'; transactionHash: string };

const wagmi = vi.hoisted(() => ({
  onMutate: undefined as undefined | ((variables: object) => void),
  onWriteSuccess: undefined as undefined | ((hash: `0x${string}`, variables?: object) => void),
  onWriteError: undefined as undefined | ((err: Error, variables?: object) => void),
  writeContract: vi.fn(),
  variables: undefined as object | undefined,
  mutationHash: undefined as `0x${string}` | undefined,
  receipt: {
    isLoading: false,
    isSuccess: false,
    failure: null as Error | null,
    data: undefined as Receipt | undefined
  }
}));

vi.mock('wagmi', () => ({
  useConnection: () => ({ connector: undefined, address: '0x00000000000000000000000000000000000000aA' }),
  useSimulateContract: (params: { functionName?: string }) => ({
    data: { request: { __mock: 'request', functionName: params.functionName } },
    isLoading: false,
    error: null,
    refetch: async () => ({
      data: { request: { __mock: 'request', functionName: params.functionName } },
      error: null
    })
  }),
  useWriteContract: (opts: {
    mutation: {
      onMutate?: (variables: object) => void;
      onSuccess?: (hash: `0x${string}`, variables?: object) => void;
      onError?: (err: Error, variables?: object) => void;
    };
  }) => {
    wagmi.onMutate = opts.mutation.onMutate;
    wagmi.onWriteSuccess = opts.mutation.onSuccess;
    wagmi.onWriteError = opts.mutation.onError;
    return {
      writeContract: wagmi.writeContract,
      error: null,
      data: wagmi.mutationHash,
      variables: wagmi.variables,
      isPending: false,
      reset: vi.fn()
    };
  }
}));

vi.mock('@/hooks/shared/useTransactionOutcome', () => ({
  useTransactionOutcome: () => ({
    isPending: wagmi.receipt.isLoading,
    isSuccess: wagmi.receipt.isSuccess,
    failure: wagmi.receipt.failure,
    receipt: wagmi.receipt.data
  })
}));

vi.mock('@/hooks/shared/useWaitForSafeTxHash', () => ({
  useWaitForSafeTxHash: () => ({ transactionHash: undefined, isSafeApp: false })
}));

import { useSequentialTransactionFlow } from '@/hooks/shared/useSequentialTransactionFlow';

const makeCall = (functionName: string) =>
  ({ to: '0x0000000000000000000000000000000000000001', abi: [], functionName, args: [] }) as unknown as Call;
const APPROVE = makeCall('approve');
const SUPPLY = makeCall('supply');

function resetWagmi() {
  wagmi.onMutate = undefined;
  wagmi.onWriteSuccess = undefined;
  wagmi.onWriteError = undefined;
  wagmi.variables = undefined;
  wagmi.mutationHash = undefined;
  wagmi.receipt = { isLoading: false, isSuccess: false, failure: null, data: undefined };
  // Like wagmi: the request becomes the mutation's variables and reaches onMutate.
  wagmi.writeContract = vi.fn((request: object) => {
    wagmi.variables = request;
    wagmi.onMutate?.(request);
  });
}

type Log = string[];

function setup(
  initialCalls: Call[],
  opts: { withLegMined?: boolean; strict?: boolean; legMined?: (leg: MinedLeg) => void } = {}
) {
  const log: Log = [];
  const legs: { leg: MinedLeg; variables?: TxMutateVariables }[] = [];
  let calls = initialCalls;
  const onLegMined =
    opts.withLegMined === false
      ? undefined
      : (leg: MinedLeg, variables?: TxMutateVariables) => {
          legs.push({ leg, variables });
          log.push(`legMined:${leg.index}:${leg.hash}${leg.isLast ? ':last' : ''}`);
          opts.legMined?.(leg);
        };
  const wrapper = opts.strict
    ? ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>
    : undefined;
  const hook = renderHook(
    () =>
      useSequentialTransactionFlow({
        calls,
        // Fresh inline callbacks every render, as most callers pass them.
        onMutate: variables => log.push(`mutate:${variables?.functionName}`),
        onStart: hash => log.push(`start:${hash}`),
        onReceipt: receipt => log.push(`receipt:${receipt.transactionHash}`),
        onSuccess: hash => log.push(`success:${hash}`),
        onError: (error, hash) => log.push(`error:${hash}:${error.message}`),
        onLegMined
      }),
    { wrapper }
  );
  const broadcast = (hash: `0x${string}`) => {
    act(() => {
      wagmi.receipt = { isLoading: true, isSuccess: false, failure: null, data: undefined };
      wagmi.mutationHash = hash;
      wagmi.onWriteSuccess?.(hash, wagmi.variables);
    });
    hook.rerender();
  };
  const mine = (hash: string, status: 'success' | 'reverted' = 'success') => {
    act(() => {
      wagmi.receipt = {
        isLoading: false,
        isSuccess: status === 'success',
        failure: status === 'success' ? null : new Error('reverted'),
        data: { blockNumber: 7n, status, transactionHash: hash }
      };
    });
    hook.rerender();
  };
  const setCalls = (next: Call[]) => {
    calls = next;
  };
  return { hook, log, legs, broadcast, mine, setCalls };
}

describe('useSequentialTransactionFlow — onLegMined (APP-665)', () => {
  beforeEach(resetWagmi);
  afterEach(() => vi.clearAllMocks());

  it('reports each leg once, in order, before the next prompt and before onReceipt/onSuccess', () => {
    const { hook, log, legs, broadcast, mine, setCalls } = setup([APPROVE, SUPPLY]);

    act(() => hook.result.current.execute());
    broadcast('0xapprove');
    mine('0xapprove');
    // The live calls drop the mined approve; the report still comes from the frozen run.
    setCalls([SUPPLY]);
    hook.rerender();
    broadcast('0xsupply');
    mine('0xsupply');

    expect(log).toEqual([
      'mutate:approve',
      'start:0xapprove',
      'legMined:0:0xapprove',
      'mutate:supply',
      'start:0xsupply',
      'legMined:1:0xsupply:last',
      'receipt:0xsupply',
      'success:0xsupply'
    ]);
    expect(legs[0].leg).toMatchObject({
      index: 0,
      isLast: false,
      hash: '0xapprove',
      sentHash: '0xapprove',
      functionName: 'approve'
    });
    expect(legs[0].leg.receipt.status).toBe('success');
    expect(legs[1].leg).toMatchObject({ index: 1, isLast: true, functionName: 'supply' });
    // The variables are the object onMutate got for that leg's prompt.
    expect(legs[1].variables).toBe(wagmi.writeContract.mock.calls[1][0]);
  });

  it('reports a single call once, as the last leg', () => {
    const { hook, legs, broadcast, mine } = setup([SUPPLY]);
    act(() => hook.result.current.execute());
    broadcast('0xsupply');
    mine('0xsupply');
    hook.rerender();
    hook.rerender();

    expect(legs).toHaveLength(1);
    expect(legs[0].leg).toMatchObject({ index: 0, isLast: true, hash: '0xsupply' });
  });

  it('never reports a reverted leg', () => {
    const { hook, log, legs, broadcast, mine } = setup([APPROVE, SUPPLY]);
    act(() => hook.result.current.execute());
    broadcast('0xapprove');
    mine('0xapprove');
    broadcast('0xsupply');
    mine('0xsupply', 'reverted');

    expect(legs.map(l => l.leg.index)).toEqual([0]);
    expect(log).toContain('error:0xsupply:reverted');
    expect(log.some(entry => entry.startsWith('success:'))).toBe(false);
  });

  it('reports the hash that mined for a sped-up leg, and the hash the wallet returned as sentHash', () => {
    const { hook, legs, broadcast } = setup([SUPPLY]);
    act(() => hook.result.current.execute());
    broadcast('0xsent');
    act(() => {
      wagmi.receipt = {
        isLoading: false,
        isSuccess: true,
        failure: null,
        data: { blockNumber: 7n, status: 'success', transactionHash: '0xrepriced' }
      };
    });
    hook.rerender();

    expect(legs[0].leg).toMatchObject({ hash: '0xrepriced', sentHash: '0xsent' });
  });

  it('reports nothing without a receipt, and the run still advances', () => {
    const { hook, legs, broadcast } = setup([APPROVE, SUPPLY]);
    act(() => hook.result.current.execute());
    broadcast('0xapprove');
    act(() => {
      wagmi.receipt = { isLoading: false, isSuccess: true, failure: null, data: undefined };
    });
    hook.rerender();

    expect(legs).toHaveLength(0);
    expect(hook.result.current.currentCallIndex).toBe(1);
  });

  it('keeps the run going when the callback throws', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { hook, log, broadcast, mine } = setup([APPROVE, SUPPLY], {
      legMined: () => {
        throw new Error('observer failed');
      }
    });
    act(() => hook.result.current.execute());
    broadcast('0xapprove');
    mine('0xapprove');
    broadcast('0xsupply');
    mine('0xsupply');

    expect(log).toContain('mutate:supply');
    expect(log.at(-1)).toBe('success:0xsupply');
    errorSpy.mockRestore();
  });

  it('reports each leg once under StrictMode and repeated renders', () => {
    const { hook, legs, broadcast, mine } = setup([APPROVE, SUPPLY], { strict: true });
    act(() => hook.result.current.execute());
    broadcast('0xapprove');
    mine('0xapprove');
    hook.rerender();
    hook.rerender();
    broadcast('0xsupply');
    mine('0xsupply');
    hook.rerender();

    expect(legs.map(l => `${l.leg.index}:${l.leg.hash}`)).toEqual(['0:0xapprove', '1:0xsupply']);
  });

  it('leaves existing callers unchanged: same callbacks and dispatches with or without onLegMined', () => {
    const script = (withLegMined: boolean) => {
      resetWagmi();
      const run = setup([APPROVE, SUPPLY], { withLegMined });
      act(() => run.hook.result.current.execute());
      run.broadcast('0xapprove');
      run.mine('0xapprove');
      const midIndex = run.hook.result.current.currentCallIndex;
      run.broadcast('0xsupply');
      run.mine('0xsupply');
      return {
        log: run.log.filter(entry => !entry.startsWith('legMined')),
        dispatches: wagmi.writeContract.mock.calls.map(
          ([request]) => (request as { functionName: string }).functionName
        ),
        midIndex,
        finalIndex: run.hook.result.current.currentCallIndex,
        isLoading: run.hook.result.current.isLoading
      };
    };

    expect(script(true)).toEqual(script(false));
  });
});
