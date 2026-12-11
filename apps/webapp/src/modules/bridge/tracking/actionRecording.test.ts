import { describe, expect, it, vi } from 'vitest';
import type { TransactionReceipt } from 'viem';
import type { MinedLeg } from '@/hooks/hooks';
import type { TxCallbacks } from '@/modules/ui/context/transactionContract';
import { TransactionReplacedError, TransactionRevertedError } from '@/hooks/shared/useTransactionOutcome';
import { withActionRecording } from './actionRecording';

const setup = () => {
  const inner: TxCallbacks = { onMutate: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
  const onSent = vi.fn();
  const onConfirmed = vi.fn();
  const onReverted = vi.fn();
  const callbacks = withActionRecording(() => inner, { onSent, onConfirmed, onReverted });
  return { inner, onSent, onConfirmed, onReverted, callbacks };
};

const reverted = new TransactionRevertedError();

describe('withActionRecording', () => {
  it('records the action as sent at broadcast, then confirms it once mined', () => {
    const { inner, onSent, onConfirmed, callbacks } = setup();
    callbacks.onMutate({ functionName: 'claim' });
    callbacks.onStart('0xclaim');
    expect(onSent).toHaveBeenCalledWith('0xclaim');
    expect(onConfirmed).not.toHaveBeenCalled();
    callbacks.onSuccess('0xclaim', 42n);
    expect(onConfirmed).toHaveBeenCalledWith('0xclaim');
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(inner.onMutate).toHaveBeenCalled();
    expect(inner.onStart).toHaveBeenCalledWith('0xclaim');
    expect(inner.onSuccess).toHaveBeenCalledWith('0xclaim', 42n);
  });

  // A wallet that runs a bundle as separate transactions: the claim's sale lands in another one.
  it('confirms a bundle run apart with every transaction it ran', () => {
    const { inner, onConfirmed, callbacks } = setup();
    callbacks.onStart(undefined);
    callbacks.onSuccess('0xreceive', 7n, ['0xreceive', '0xsell']);
    expect(onConfirmed).toHaveBeenCalledWith('0xreceive', ['0xreceive', '0xsell']);
    expect(inner.onSuccess).toHaveBeenCalledWith('0xreceive', 7n, ['0xreceive', '0xsell']);
  });

  it('drops the sent action when its transaction reverted', () => {
    const { inner, onReverted, callbacks } = setup();
    callbacks.onStart('0xclaim');
    callbacks.onError(reverted, '0xclaim');
    expect(onReverted).toHaveBeenCalledWith('0xclaim');
    expect(inner.onError).toHaveBeenCalledWith(reverted, '0xclaim');
  });

  it('keeps the sent action when the receipt wait fails without a revert', () => {
    const { onReverted, callbacks } = setup();
    callbacks.onStart('0xclaim');
    callbacks.onError(new Error('Timed out while waiting for transaction'), '0xclaim');
    expect(onReverted).not.toHaveBeenCalled();
  });

  it('drops nothing for a revert reported with another hash, or before broadcast', () => {
    const { onReverted, callbacks } = setup();
    callbacks.onError(reverted);
    callbacks.onStart('0xclaim');
    callbacks.onError(reverted, '0xother');
    expect(onReverted).not.toHaveBeenCalled();
  });

  it('confirms with the success hash when the start had none', () => {
    const { onSent, onConfirmed, callbacks } = setup();
    callbacks.onStart(undefined);
    expect(onSent).not.toHaveBeenCalled();
    callbacks.onSuccess('0xclaim');
    expect(onConfirmed).toHaveBeenCalledWith('0xclaim');
  });
});

describe('withActionRecording, a sent action cancelled or replaced in the wallet', () => {
  it('drops the sent action, so the user can claim again', () => {
    const { onReverted, callbacks } = setup();
    callbacks.onStart('0xclaim');
    callbacks.onError(
      new TransactionReplacedError(new Error('Transaction replaced in the wallet.')),
      '0xclaim'
    );
    expect(onReverted).toHaveBeenCalledWith('0xclaim');
  });
});

describe('withActionRecording, a sent action sped up in the wallet', () => {
  it('drops the action sent first when the faster transaction reverts', () => {
    const { onSent, onReverted, callbacks } = setup();
    callbacks.onStart('0xclaim');
    callbacks.onStart('0xfaster');
    expect(onSent).toHaveBeenCalledTimes(1);
    callbacks.onError(reverted, '0xfaster');
    expect(onReverted).toHaveBeenCalledWith('0xclaim');
  });
});

describe('withActionRecording, an action signed after other legs', () => {
  const setupLegs = () => {
    const onSent = vi.fn();
    const onConfirmed = vi.fn();
    const onReverted = vi.fn();
    const inner: TxCallbacks = { onMutate: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
    const callbacks = withActionRecording(() => inner, {
      onSent,
      onConfirmed,
      onReverted,
      actionFunctionName: 'sellGem'
    });
    const leg = (functionName: string, hash: string) => {
      callbacks.onMutate({ functionName });
      callbacks.onStart(hash);
    };
    return { inner, onSent, onConfirmed, onReverted, callbacks, leg };
  };

  it('never records the approve before the action as the action', () => {
    const { onSent, onConfirmed, onReverted, callbacks, leg } = setupLegs();
    leg('approve', '0xapprove');
    expect(onSent).not.toHaveBeenCalled();
    callbacks.onMutate({ functionName: 'sellGem' });
    callbacks.onError(new Error('User rejected the request.'));
    expect(onSent).not.toHaveBeenCalled();
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(onReverted).not.toHaveBeenCalled();
  });

  it('records the action from its own leg, after the approve', () => {
    const { inner, onSent, onConfirmed, callbacks, leg } = setupLegs();
    leg('approve', '0xapprove');
    leg('sellGem', '0xsell');
    expect(onSent).toHaveBeenCalledExactlyOnceWith('0xsell');
    callbacks.onSuccess('0xsell');
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith('0xsell');
    expect(inner.onStart).toHaveBeenCalledWith('0xapprove');
  });

  it('drops nothing when the approve before the action reverts', () => {
    const { onReverted, callbacks, leg } = setupLegs();
    leg('approve', '0xapprove');
    callbacks.onError(reverted, '0xapprove');
    expect(onReverted).not.toHaveBeenCalled();
  });

  it('drops the action sped up in the wallet when the faster one reverts', () => {
    const { onSent, onReverted, callbacks, leg } = setupLegs();
    leg('approve', '0xapprove');
    leg('sellGem', '0xsell');
    callbacks.onStart('0xfaster');
    expect(onSent).toHaveBeenCalledTimes(1);
    callbacks.onError(reverted, '0xfaster');
    expect(onReverted).toHaveBeenCalledExactlyOnceWith('0xsell');
  });
});

describe('withActionRecording, an action followed by other legs', () => {
  const setupLegs = () => {
    const onSent = vi.fn();
    const onConfirmed = vi.fn();
    const onReverted = vi.fn();
    const inner: TxCallbacks = { onMutate: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
    const callbacks = withActionRecording(() => inner, {
      onSent,
      onConfirmed,
      onReverted,
      actionFunctionName: 'receiveMessage'
    });
    const leg = (functionName: string, hash: string) => {
      callbacks.onMutate({ functionName });
      callbacks.onStart(hash);
    };
    // As the engine does: a leg's receipt is reported before the next leg's prompt.
    const mined = (functionName: string, hash: string) =>
      callbacks.onLegMined({
        index: 0,
        isLast: false,
        hash,
        sentHash: hash,
        functionName,
        receipt: { status: 'success', transactionHash: hash } as unknown as TransactionReceipt
      });
    return { onSent, onConfirmed, onReverted, callbacks, leg, mined };
  };

  it('confirms the action under its own hash from its receipt, and keeps it when the sale reverts', () => {
    const { onSent, onConfirmed, onReverted, callbacks, leg, mined } = setupLegs();
    leg('receiveMessage', '0xreceive');
    expect(onSent).toHaveBeenCalledExactlyOnceWith('0xreceive');
    mined('receiveMessage', '0xreceive');
    leg('approve', '0xapprove');
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith('0xreceive');
    leg('sellGem', '0xsell');
    callbacks.onError(reverted, '0xsell');
    expect(onReverted).not.toHaveBeenCalled();
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('confirms the sped-up action under the hash that mined', () => {
    const { onConfirmed, callbacks, leg, mined } = setupLegs();
    leg('receiveMessage', '0xreceive');
    callbacks.onStart('0xfaster');
    mined('receiveMessage', '0xfaster');
    leg('sellGem', '0xsell');
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith('0xfaster');
  });

  it('still confirms the last leg once the run succeeds, on the action, so its sale is read', () => {
    const { onConfirmed, callbacks, leg, mined } = setupLegs();
    leg('receiveMessage', '0xreceive');
    mined('receiveMessage', '0xreceive');
    leg('sellGem', '0xsell');
    callbacks.onSuccess('0xsell');
    expect(onConfirmed.mock.calls).toEqual([['0xreceive'], ['0xreceive', ['0xreceive', '0xsell']]]);
  });

  // A Safe's run gets no leg receipts: only its legs' Safe tx hashes.
  it('for a Safe, confirms nothing early and drops nothing when the sale reverts on chain', () => {
    const { onSent, onConfirmed, onReverted, callbacks, leg } = setupLegs();
    leg('receiveMessage', '0xsafe-receive');
    leg('approve', '0xsafe-approve');
    leg('sellGem', '0xsafe-sell');
    expect(onSent).toHaveBeenCalledExactlyOnceWith('0xsafe-receive');
    expect(onConfirmed).not.toHaveBeenCalled();
    callbacks.onError(reverted, '0xsafe-sell');
    expect(onReverted).not.toHaveBeenCalled();
  });

  it("confirms nothing from a later leg's prompt alone", () => {
    const { onConfirmed, onReverted, callbacks, leg } = setupLegs();
    leg('receiveMessage', '0xreceive');
    leg('approve', '0xapprove');
    leg('sellGem', '0xsell');
    expect(onConfirmed).not.toHaveBeenCalled();
    callbacks.onError(reverted, '0xsell');
    expect(onReverted).not.toHaveBeenCalled();
  });

  it('drops the action when its own leg reverts', () => {
    const { onReverted, callbacks, leg } = setupLegs();
    leg('receiveMessage', '0xreceive');
    callbacks.onError(reverted, '0xreceive');
    expect(onReverted).toHaveBeenCalledExactlyOnceWith('0xreceive');
  });
});

// A bundle starts with no hash: the action was recorded as sent under the wallet's calls id.
describe('withActionRecording, an action sent as a wallet bundle', () => {
  const bundleSetup = (calls: string | null = '0xcalls') => {
    const inner: TxCallbacks = { onMutate: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
    const onReverted = vi.fn();
    const onConfirmed = vi.fn();
    const callbacks = withActionRecording(() => inner, {
      onSent: vi.fn(),
      onConfirmed,
      onReverted,
      readBundle: () => calls ?? undefined
    });
    return { inner, onReverted, onConfirmed, callbacks };
  };
  const batchFailed = new Error('ERROR: Batch transaction failed');

  it.each([
    ['failed', batchFailed, undefined],
    ['reverted in one of its transactions', batchFailed, '0xsell'],
    ['reverted', reverted, '0xreceive']
  ])('drops it by its calls id when the bundle %s', (_, error, hash) => {
    const { inner, onReverted, callbacks } = bundleSetup();
    callbacks.onStart(undefined);
    callbacks.onError(error, hash);
    expect(onReverted).toHaveBeenCalledWith('0xcalls');
    expect(inner.onError).toHaveBeenCalledWith(error, hash);
  });

  it('keeps it when the wait fails without the bundle failing, or once it succeeded', () => {
    const waiting = bundleSetup();
    waiting.callbacks.onStart(undefined);
    waiting.callbacks.onError(new Error('Timed out while waiting for transaction'), '0xreceive');
    expect(waiting.onReverted).not.toHaveBeenCalled();

    const done = bundleSetup();
    done.callbacks.onStart(undefined);
    done.callbacks.onSuccess('0xreceive', 7n, ['0xreceive', '0xsell']);
    done.callbacks.onError(batchFailed);
    expect(done.onConfirmed).toHaveBeenCalledWith('0xreceive', ['0xreceive', '0xsell'], '0xcalls');
    expect(done.onReverted).not.toHaveBeenCalled();
  });

  it('confirms with the calls id read when the wallet accepted it, though the card no longer lists it', () => {
    let calls: string | undefined = '0xcalls';
    const inner: TxCallbacks = { onMutate: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
    const onConfirmed = vi.fn();
    const callbacks = withActionRecording(() => inner, {
      onSent: vi.fn(),
      onConfirmed,
      onReverted: vi.fn(),
      readBundle: () => calls
    });
    callbacks.onStart(undefined);
    // The tracker read the bundle's hash first and confirmed the action on the card.
    calls = undefined;
    callbacks.onSuccess('0xclaim', 7n);
    expect(onConfirmed).toHaveBeenCalledWith('0xclaim', undefined, '0xcalls');
  });

  it('confirms a single transaction with no calls id', () => {
    const { callbacks, onConfirmed } = bundleSetup(null);
    callbacks.onStart('0xclaim');
    callbacks.onSuccess('0xclaim', 7n);
    expect(onConfirmed).toHaveBeenCalledWith('0xclaim');
  });

  it('drops nothing when no bundle was recorded, or for a failure before the wallet accepted it', () => {
    const none = bundleSetup(null);
    none.callbacks.onStart(undefined);
    none.callbacks.onError(batchFailed);
    expect(none.onReverted).not.toHaveBeenCalled();

    const early = bundleSetup();
    early.callbacks.onError(batchFailed);
    expect(early.onReverted).not.toHaveBeenCalled();
  });
});

// APP-665: a leg's receipt confirms the action, without waiting for the next leg's prompt.
describe('withActionRecording, legs reported from their receipts', () => {
  const mined = (index: number, functionName: string, hash: string, isLast = false): MinedLeg => ({
    index,
    isLast,
    hash,
    sentHash: hash,
    functionName,
    receipt: { status: 'success', transactionHash: hash } as unknown as TransactionReceipt
  });
  const setupLegs = () => {
    const onSent = vi.fn();
    const onConfirmed = vi.fn();
    const onReverted = vi.fn();
    const inner: TxCallbacks = { onMutate: vi.fn(), onStart: vi.fn(), onSuccess: vi.fn(), onError: vi.fn() };
    const callbacks = withActionRecording(() => inner, {
      onSent,
      onConfirmed,
      onReverted,
      actionFunctionName: 'receiveMessage'
    });
    const leg = (functionName: string, hash: string) => {
      callbacks.onMutate({ functionName });
      callbacks.onStart(hash);
    };
    return { inner, onSent, onConfirmed, onReverted, callbacks, leg };
  };

  it("confirms the action from its own leg's receipt when later legs follow, though their prompts never open", () => {
    const { onConfirmed, onReverted, callbacks, leg } = setupLegs();
    leg('receiveMessage', '0xreceive');
    callbacks.onLegMined(mined(0, 'receiveMessage', '0xreceive'));
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith('0xreceive');
    callbacks.onError(new Error('The simulation failed'), '');
    expect(onReverted).not.toHaveBeenCalled();
  });

  it('confirms under the hash that mined, and the sale joins it at the run end', () => {
    const { onConfirmed, callbacks, leg } = setupLegs();
    leg('receiveMessage', '0xreceive');
    callbacks.onStart('0xfaster');
    callbacks.onLegMined(mined(0, 'receiveMessage', '0xfaster'));
    leg('sellGem', '0xsell');
    callbacks.onLegMined(mined(1, 'sellGem', '0xsell', true));
    callbacks.onSuccess('0xsell');
    expect(onConfirmed.mock.calls).toEqual([['0xfaster'], ['0xfaster', ['0xfaster', '0xsell']]]);
  });

  it('records nothing from another leg, nor from the action again', () => {
    const { onConfirmed, callbacks, leg } = setupLegs();
    leg('receiveMessage', '0xreceive');
    callbacks.onLegMined(mined(0, 'receiveMessage', '0xreceive'));
    callbacks.onLegMined(mined(0, 'receiveMessage', '0xreceive'));
    leg('approve', '0xapprove');
    callbacks.onLegMined(mined(1, 'approve', '0xapprove'));
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith('0xreceive');
  });

  // A card settled before the engine's onSuccess would end the run as a chain read.
  it("leaves the run's last leg to confirm at onSuccess", () => {
    const { onConfirmed, callbacks, leg } = setupLegs();
    leg('receiveMessage', '0xreceive');
    callbacks.onLegMined(mined(0, 'receiveMessage', '0xreceive', true));
    expect(onConfirmed).not.toHaveBeenCalled();
    callbacks.onSuccess('0xreceive', 5n);
    expect(onConfirmed).toHaveBeenCalledExactlyOnceWith('0xreceive');
  });
});
