/**
 * @vitest-environment happy-dom
 */
// APP-665: each leg mined one at a time reaches the run that opened its prompt, even after another Confirm.
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAddress, type Call, type PublicClient, type TransactionReceipt } from 'viem';
import type { TxMutateVariables } from '@/hooks';
import type { MinedLeg } from '@/hooks/hooks';
import { useBridgeCallLegs } from './useBridgeCallLegs';

type FlowArgs = {
  onMutate: (variables?: TxMutateVariables) => void;
  onStart: (hash?: string, variables?: TxMutateVariables) => void;
  onLegMined?: (leg: MinedLeg, variables?: TxMutateVariables) => void;
};

const mocks = vi.hoisted(() => ({ flows: [] as FlowArgs[], batchFlows: [] as FlowArgs[], execute: vi.fn() }));

vi.mock('@/hooks/shared/useSendBatchTransactionFlow', () => ({
  useSendBatchTransactionFlow: (args: FlowArgs) => {
    mocks.batchFlows.push(args);
    return {
      execute: vi.fn(),
      reset: vi.fn(),
      prepared: false,
      isLoading: false,
      error: null,
      currentCallIndex: 0,
      batchUnavailable: true
    };
  }
}));
vi.mock('@/hooks/shared/useSequentialTransactionFlow', () => ({
  useSequentialTransactionFlow: (args: FlowArgs) => {
    mocks.flows.push(args);
    return { prepared: true, error: null, execute: mocks.execute, reset: vi.fn(), detached: false };
  }
}));

const SENDER = getAddress('0x71C7656EC7ab88b098defB751B7401B5f6d8976F');
const CALLS = [{ to: SENDER, data: '0x01' }] as Call[];
const prompt = (functionName: string) => ({ functionName, args: [] }) as unknown as TxMutateVariables;
const minedLeg = (index: number, hash: string, functionName: string, isLast = false): MinedLeg => ({
  index,
  isLast,
  hash,
  sentHash: hash,
  functionName,
  receipt: { status: 'success', transactionHash: hash } as unknown as TransactionReceipt
});

function mount() {
  const onLegMined = vi.fn();
  const { result } = renderHook(() =>
    useBridgeCallLegs({
      calls: CALLS,
      chainId: 1,
      client: {} as PublicClient,
      from: SENDER,
      sendFunctionName: 'receiveMessage',
      preflight: async () => undefined,
      onLegMined,
      getCallbacks: () => ({ onMutate: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() })
    })
  );
  return {
    flow: () => mocks.flows.at(-1)!,
    onLegMined,
    reset: () => act(() => result.current.reset()),
    execute: (context: unknown) => act(async () => result.current.execute(context))
  };
}

describe('useBridgeCallLegs: onLegMined (APP-665)', () => {
  beforeEach(() => {
    mocks.flows = [];
    mocks.batchFlows = [];
    mocks.execute.mockClear();
  });

  it('hands a mined leg to the run that opened its prompt', async () => {
    const view = mount();
    const run = { card: 'a' };
    await view.execute(run);
    const receive = prompt('receiveMessage');
    const leg = minedLeg(0, '0xreceive', 'receiveMessage');
    act(() => {
      view.flow().onMutate(receive);
      view.flow().onStart('0xreceive', receive);
      view.flow().onLegMined?.(leg, receive);
    });
    expect(view.onLegMined).toHaveBeenCalledExactlyOnceWith(leg, run);
  });

  it("keeps a leg on its own run's context after a reset and another Confirm", async () => {
    const view = mount();
    const first = { card: 'a' };
    const second = { card: 'b' };
    await view.execute(first);
    const receive = prompt('receiveMessage');
    act(() => {
      view.flow().onMutate(receive);
      view.flow().onStart('0xreceive', receive);
    });
    view.reset();
    await view.execute(second);
    const leg = minedLeg(0, '0xreceive', 'receiveMessage');
    act(() => view.flow().onLegMined?.(leg, receive));
    expect(view.onLegMined).toHaveBeenCalledExactlyOnceWith(leg, first);
  });

  it('reports a leg whose prompt has no run context without one', () => {
    const view = mount();
    const leg = minedLeg(1, '0xsell', 'sellGem', true);
    act(() => view.flow().onLegMined?.(leg, prompt('sellGem')));
    act(() => view.flow().onLegMined?.(leg));
    expect(view.onLegMined.mock.calls).toEqual([[leg], [leg]]);
  });

  it('gives the bundle engine no per-leg report', () => {
    mount();
    expect(mocks.batchFlows.at(-1)?.onLegMined).toBeUndefined();
  });
});
