import { StrictMode, useEffect, useRef, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseError, InsufficientFundsError, TransactionExecutionError } from 'viem';
import type { TxCallbacks } from './transactionContract';
import type { TransactionStep } from '@/modules/ui/components/TransactionModal';
import { assignSequentialWrites } from '@/modules/ui/components/transactionStepsModel';

// Flip per-test to exercise the bundled failure treatment (vi.mock factories
// are hoisted, so the flags live in a hoisted holder).
const batch = vi.hoisted(() => ({ enabled: false, supported: false }));

// Render the real TransactionProvider + TransactionModal: stub only its chain,
// wallet, batch, analytics, and error-reporting reads.
// The provider needs a live wagmi tree; these suites exercise the transaction
// state machine, so the shared chain switch is stubbed inert.
vi.mock('@/modules/ui/context/NetworkSwitchContext', () => ({
  useNetworkSwitch: () => ({
    handleSwitchChain: vi.fn(),
    isSwitchPending: false,
    switchVariables: undefined,
    canSwitchChain: true
  })
}));

vi.mock('wagmi', async io => ({
  ...(await io<typeof import('wagmi')>()),
  useChainId: () => 1,
  useChains: () => [{ id: 1, name: 'Ethereum' }],
  useConnection: () => ({ address: '0x0000000000000000000000000000000000000001', isConnected: true })
}));
vi.mock('@/hooks', async io => ({
  ...(await io<typeof import('@/hooks')>()),
  useIsSafeWallet: () => false,
  useIsBatchSupported: () => ({ data: batch.supported })
}));
vi.mock('@/modules/ui/hooks/useBatchToggle', () => ({ useBatchToggle: () => [batch.enabled, () => {}] }));
vi.mock('@/modules/sentry/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/modules/analytics/hooks/useAppAnalytics', () => ({
  useAppAnalytics: () => ({
    trackWidgetReviewViewed: vi.fn(),
    trackTransactionStarted: vi.fn(),
    trackTransactionCompleted: vi.fn()
  })
}));
vi.mock('@/modules/analytics/context/AnalyticsFlowContext', () => ({
  useAnalyticsFlow: () => ({ startNewFlow: vi.fn(), getFlowId: () => 'flow-test' })
}));

// Render motion elements synchronously so AnimatePresence transitions are deterministic.
vi.mock('motion/react', async io => {
  const actual = await io<typeof import('motion/react')>();
  const React = await import('react');
  const MOTION_PROPS = new Set(['initial', 'animate', 'exit', 'transition', 'variants', 'layout']);
  const strip = (props: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(props).filter(([key]) => !MOTION_PROPS.has(key)));
  const tag =
    (element: string) =>
    ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) =>
      React.createElement(element, strip(rest), children);
  return {
    ...actual,
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, element) => tag(element as string) })
  };
});

import { TransactionProvider, useTransaction } from './TransactionContext';
import { reportError } from '@/modules/sentry/reportError';
import { TransactionRevertedError } from '@/hooks/shared/useTransactionOutcome';
import { TransactionOutcomeUnknownError } from '@/hooks/shared/useSendBatchTransactionFlow';
import { queryClient } from '@/lib/queryClient';

i18n.load('en', {});
i18n.activate('en');

const supplySteps: TransactionStep[] = [
  { label: 'Approve', tokenSymbol: 'USDS', failureDetail: "The USDS hasn't been approved." },
  { label: 'Supply', tokenSymbol: 'USDS' }
];

function Harness({
  steps,
  onConfirm,
  onReady
}: {
  steps: TransactionStep[];
  onConfirm: () => void;
  onReady: (cb: TxCallbacks) => void;
}) {
  const { launch, txCallbacks } = useTransaction();
  const started = useRef(false);
  // Report the LATEST callbacks on every render: they are bound to the session
  // generation that rendered them, so tests must capture them post-launch, the
  // way real engines do.
  useEffect(() => {
    onReady(txCallbacks);
  });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    launch({ title: 'Supply USDS', usdValue: 0, supportedChainIds: [1], steps, onConfirm });
  }, [launch, steps, onConfirm]);
  return null;
}

function FailureProbe() {
  return <output data-testid="failure-may-still-mine">{String(useTransaction().failureMayStillMine)}</output>;
}
const failureMayStillMine = () => screen.getByTestId('failure-may-still-mine').textContent;

// Opens the modal, advances to the transaction screen, and fails the first step.
function renderFailedFlow(
  steps: TransactionStep[],
  onConfirm: () => void = () => {},
  error: Error = new Error('boom')
): TxCallbacks {
  let cb!: TxCallbacks;
  render(
    <StrictMode>
      <I18nProvider i18n={i18n}>
        <TransactionProvider>
          <Harness steps={steps} onConfirm={onConfirm} onReady={c => (cb = c)} />
          <FailureProbe />
        </TransactionProvider>
      </I18nProvider>
    </StrictMode>
  );
  fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
  act(() => cb.onMutate());
  act(() => cb.onStart('0xapprove'));
  act(() => cb.onError(error, '0xapprove'));
  return cb;
}

// Opens the modal and fails the first write while its wallet prompt is still
// open: onMutate ran, but the wallet never accepted it, so no onStart and no hash.
function renderUnsentFailure(steps: TransactionStep[], error: Error): TxCallbacks {
  let cb!: TxCallbacks;
  render(
    <StrictMode>
      <I18nProvider i18n={i18n}>
        <TransactionProvider>
          <Harness steps={steps} onConfirm={() => {}} onReady={c => (cb = c)} />
        </TransactionProvider>
      </I18nProvider>
    </StrictMode>
  );
  fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
  act(() => cb.onMutate());
  act(() => cb.onError(error, ''));
  return cb;
}

// WalletConnect's wording when the user leaves the request open until it lapses.
const expiredRequest = () => new Error('Request expired. Please try again.');

// What viem hands back when the node answers a send with "insufficient funds": its
// own typed error, whose message no longer carries those words.
const insufficientFunds = () =>
  new TransactionExecutionError(
    new InsufficientFundsError({ cause: new BaseError('insufficient funds for gas * price + value') }),
    { account: null }
  );
const NO_GAS_COPY = "Your wallet doesn't have enough ETH to pay the network fee. Add ETH and try again.";

describe('TransactionModal failure & recovery', () => {
  beforeEach(() => {
    i18n.activate('en');
    batch.enabled = false;
    batch.supported = false;
  });
  afterEach(() => vi.clearAllMocks());

  it('standard flow: retitles the failed step with the rollback copy and an inline Try again, replacing the footer', () => {
    renderFailedFlow(supplySteps);

    // Inline treatment on the failed step row.
    expect(screen.getByText('Approve failed')).toBeDefined();
    expect(
      screen.getByText("The network rolled back your transaction. The USDS hasn't been approved.")
    ).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();

    // The later step stays as a plain upcoming row.
    expect(screen.getByText('Supply')).toBeDefined();

    // The old bottom treatment is replaced by the inline one.
    expect(screen.queryByText('Transaction failed. Please try again.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('single-step flow: the failed row tells the error in the step list, replacing the footer', () => {
    // Since the status subtitles went (design QA, Sep 2026), nothing else names
    // what failed — the failure renders as the same DS Steps row multi-step flows get.
    renderFailedFlow([
      { label: 'Supply', tokenSymbol: 'USDS', failureDetail: "The USDS hasn't been supplied." }
    ]);

    expect(screen.getByText('Supply failed')).toBeDefined();
    expect(
      screen.getByText("The network rolled back your transaction. The USDS hasn't been supplied.")
    ).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    expect(screen.getByTestId('transaction-status-badge').textContent).toContain('Transaction failed');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('a wallet Reject reads as declined — no rollback sentence, no consequence, chip says so', () => {
    // EIP-1193 4001 shape, what viem hands back when the user presses Reject.
    renderFailedFlow(
      supplySteps,
      () => {},
      Object.assign(new Error('User rejected the request.'), { code: 4001 })
    );

    expect(screen.getByText('Approve declined')).toBeDefined();
    expect(screen.getByText('You declined the request in your wallet. Nothing was sent.')).toBeDefined();
    expect(screen.queryByText(/rolled back/)).toBeNull();
    expect(screen.queryByText(/hasn't been approved/)).toBeNull();
    expect(screen.getByTestId('transaction-status-badge').textContent).toContain('Request declined');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  describe('a write the wallet never broadcast (APP-722)', () => {
    const notConfirmedSent =
      "Your wallet didn't confirm the transaction was sent. Check your wallet's activity before trying again.";
    const badge = () => screen.getByTestId('transaction-status-badge').textContent;

    it('failed in the wallet: "not confirmed" in the row, chip and title, never rolled back, with Try again', () => {
      renderUnsentFailure(supplySteps, expiredRequest());

      // A lost response can hide a send, so nothing claims it wasn't sent.
      expect(screen.getByText('Approve not confirmed')).toBeDefined();
      expect(screen.getByText(notConfirmedSent)).toBeDefined();
      expect(badge()).toContain('Not confirmed');
      expect(screen.getByRole('heading', { name: 'Transaction not confirmed' })).toBeDefined();
      expect(screen.queryByText(/not sent|Not sent|Nothing was sent|rolled back/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    });

    it('refused before reaching the wallet: certain, so it keeps "not sent" and "Nothing was sent."', () => {
      let cb!: TxCallbacks;
      render(
        <StrictMode>
          <I18nProvider i18n={i18n}>
            <TransactionProvider>
              <Harness steps={supplySteps} onConfirm={() => {}} onReady={c => (cb = c)} />
            </TransactionProvider>
          </I18nProvider>
        </StrictMode>
      );
      fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
      // No onMutate: the engine refused before handing the wallet anything.
      act(() => cb.onError(new Error('Refusing to send a batch that failed simulation: 0xdead'), ''));

      expect(screen.getByText('Approve not sent')).toBeDefined();
      expect(screen.getByText('The transaction could not be sent. Nothing was sent.')).toBeDefined();
      expect(badge()).toContain('Not sent');
      expect(screen.getByRole('heading', { name: 'Transaction not sent' })).toBeDefined();
      expect(screen.queryByText(/not confirmed/i)).toBeNull();
    });

    it('after an earlier step mined, the next write failing in the wallet reads as not confirmed', () => {
      let cb!: TxCallbacks;
      render(
        <StrictMode>
          <I18nProvider i18n={i18n}>
            <TransactionProvider>
              <Harness steps={supplySteps} onConfirm={() => {}} onReady={c => (cb = c)} />
            </TransactionProvider>
          </I18nProvider>
        </StrictMode>
      );
      fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
      act(() => cb.onMutate());
      act(() => cb.onStart('0xapprove'));
      // The approval mined; the supply's prompt is closed without a Reject.
      act(() => cb.onMutate());
      // A sequential engine hands back the approve's hash here: its mutation
      // callback still closes over the last settled mutation's data.
      act(() => cb.onError(new Error('Connection request reset. Please try again.'), '0xapprove'));

      expect(screen.getByText('Supply not confirmed')).toBeDefined();
      expect(screen.getByText(notConfirmedSent)).toBeDefined();
      expect(badge()).toContain('Not confirmed');
      expect(screen.getByRole('heading', { name: 'Transaction not confirmed' })).toBeDefined();
      expect(screen.queryByText(/not sent|Not sent|Nothing was sent|rolled back/)).toBeNull();
    });

    it('bundled: collapses to a "Transaction not confirmed" slot, not the bundled rollback copy', () => {
      batch.enabled = true;
      batch.supported = true;
      renderUnsentFailure(supplySteps, expiredRequest());

      // The collapsed row and the title share the words; the chip has its own.
      expect(screen.getAllByText('Transaction not confirmed')).toHaveLength(2);
      expect(screen.getByRole('heading', { name: 'Transaction not confirmed' })).toBeDefined();
      expect(badge()).toContain('Not confirmed');
      expect(screen.getByText(notConfirmedSent)).toBeDefined();
      expect(screen.queryByText(/not sent|Not sent|Nothing was sent|rolled back/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    });

    it('a send the node refused for insufficient funds is certainly not sent, with its own copy', () => {
      renderUnsentFailure(supplySteps, insufficientFunds());

      expect(screen.getByText('Approve not sent')).toBeDefined();
      expect(screen.getByText(NO_GAS_COPY)).toBeDefined();
      expect(badge()).toContain('Not sent');
      expect(screen.getByRole('heading', { name: 'Transaction not sent' })).toBeDefined();
      expect(screen.queryByText(/not confirmed|Nothing was sent|rolled back/i)).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    });

    it('bundled: a send refused for insufficient funds collapses to "Transaction not sent"', () => {
      batch.enabled = true;
      batch.supported = true;
      renderUnsentFailure(supplySteps, insufficientFunds());

      // The collapsed row and the title share the words; the chip has its own.
      expect(screen.getAllByText('Transaction not sent')).toHaveLength(2);
      expect(screen.getByRole('heading', { name: 'Transaction not sent' })).toBeDefined();
      expect(badge()).toContain('Not sent');
      expect(screen.getByText(NO_GAS_COPY)).toBeDefined();
      expect(screen.queryByText(/not confirmed|Nothing was sent|rolled back/i)).toBeNull();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    });

    it('still names a decoded revert caught before broadcast', () => {
      renderUnsentFailure(supplySteps, new Error('execution reverted: Foo/bar'));

      expect(screen.getByText('Approve failed')).toBeDefined();
      expect(
        screen.getByText('The transaction would fail with "Foo/bar". The USDS hasn\'t been approved.')
      ).toBeDefined();
    });

    it('a wallet Reject still reads as declined', () => {
      renderUnsentFailure(
        supplySteps,
        Object.assign(new Error('User rejected the request.'), { code: 4001 })
      );

      expect(screen.getByText('Approve declined')).toBeDefined();
      expect(screen.queryByText(/not sent/)).toBeNull();
    });

    it('a write the network saw and rolled back keeps the rollback copy', () => {
      renderFailedFlow(supplySteps, () => {}, expiredRequest());

      expect(screen.getByText('Approve failed')).toBeDefined();
      expect(
        screen.getByText("The network rolled back your transaction. The USDS hasn't been approved.")
      ).toBeDefined();
      expect(screen.queryByText(/not sent/i)).toBeNull();
    });
  });

  it('grouped writes: failing the multicall fails every row of it, with a single Try again', () => {
    // Approve mined (write 0), then the multicall (write 1) reverts.
    let cb!: TxCallbacks;
    const steps = assignSequentialWrites(
      [
        { label: 'Approve', tokenSymbol: 'SKY' },
        { label: 'Stake', tokenSymbol: 'SKY', failureDetail: "The SKY hasn't been staked." },
        { label: 'Select reward', tokenSymbol: 'SPK' },
        'Delegate voting power'
      ],
      1
    );
    render(
      <StrictMode>
        <I18nProvider i18n={i18n}>
          <TransactionProvider>
            <Harness steps={steps} onConfirm={() => {}} onReady={c => (cb = c)} />
          </TransactionProvider>
        </I18nProvider>
      </StrictMode>
    );
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    act(() => cb.onMutate());
    act(() => cb.onStart('0xapprove'));
    act(() => cb.onMutate());
    act(() => cb.onStart('0xmulticall'));
    act(() => cb.onError(new Error('boom'), '0xmulticall'));

    expect(screen.getByText('Approve')).toBeDefined();
    expect(screen.getByText('Stake failed')).toBeDefined();
    expect(screen.getByText('Select reward failed')).toBeDefined();
    expect(screen.getByText('Delegate voting power failed')).toBeDefined();
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('standard flow: Try again re-runs the flow and the failure treatment clears once it restarts', () => {
    const onConfirm = vi.fn();
    const cb = renderFailedFlow(supplySteps, onConfirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onConfirm).toHaveBeenCalledTimes(2);

    // The engine restarts from the failed step: back to the plain step list.
    act(() => cb.onMutate());
    expect(screen.queryByText('Approve failed')).toBeNull();
    expect(screen.getByText('Approve')).toBeDefined();
  });

  it('bundled flow: collapses to a "Transaction failed" slot with the retry pill in the next slot', () => {
    batch.enabled = true;
    batch.supported = true;
    renderFailedFlow(supplySteps);

    // Once for the collapsed step row, once for the header chip (Figma 2800:91683),
    // and once for the modal title, which drops "Confirm in the wallet" on failure.
    expect(screen.getAllByText('Transaction failed')).toHaveLength(3);
    expect(
      screen.getByText(
        'The network rolled back your transaction. Try again and confirm bundled transaction in your wallet.'
      )
    ).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    expect(screen.getByText('Bundled')).toBeDefined();

    // The flow's own steps are collapsed away while the failure is shown.
    expect(screen.queryByText('Approve')).toBeNull();
    expect(screen.queryByText('Supply')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('bundled flow the wallet lost track of: "Couldn\'t confirm", Close only, data refreshed (APP-651)', () => {
    batch.enabled = true;
    batch.supported = true;
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    renderFailedFlow(
      supplySteps,
      () => {},
      new TransactionOutcomeUnknownError(new Error('Unknown bundle id'))
    );

    expect(screen.getByText("Couldn't confirm")).toBeDefined();
    expect(screen.getByText("Couldn't confirm transaction")).toBeDefined();
    expect(screen.getByText('Transaction status unknown')).toBeDefined();
    expect(screen.getByText(/may still have gone through/)).toBeDefined();
    expect(screen.queryByText('Transaction failed')).toBeNull();
    // Nothing on screen sends the bundle again.
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect((screen.getByTestId('transaction-modal-back') as HTMLButtonElement).disabled).toBe(true);

    // On-chain reads, not the batch status query (its refetch would report the
    // bundle again) nor history (refreshHistoryAfterTx owns that).
    type Filters = { predicate?: (q: { queryKey: unknown[]; meta?: Record<string, unknown> }) => boolean };
    const matches = (filters: unknown, key: string, meta?: Record<string, unknown>) =>
      (filters as Filters).predicate?.({ queryKey: [key, {}], meta });
    expect(
      invalidate.mock.calls.some(
        ([filters]) =>
          matches(filters, 'readContract') &&
          !matches(filters, 'callsStatus') &&
          !matches(filters, 'savingsHistory', { history: 'indexer' })
      )
    ).toBe(true);
    const ctx = vi.mocked(reportError).mock.calls[0][1];
    expect(ctx.level).toBe('warning');
    expect(ctx.type).toBe('transaction_outcome_unknown');

    fireEvent.click(screen.getByTestId('transaction-unconfirmed-close'));
    expect(screen.queryByText("Couldn't confirm transaction")).toBeNull();
    invalidate.mockRestore();
  });

  it('says a failure may still mine only when what it sent has an outcome it could not read', () => {
    renderFailedFlow(supplySteps);
    expect(failureMayStillMine()).toBe('false');
    cleanup();

    batch.enabled = true;
    batch.supported = true;
    renderFailedFlow(
      supplySteps,
      () => {},
      new TransactionOutcomeUnknownError(new Error('Unknown bundle id'))
    );
    expect(failureMayStillMine()).toBe('true');
  });

  it('groups on-chain reverts in Sentry by flow and action, and leaves other errors to the default grouping', () => {
    renderFailedFlow(supplySteps, () => {}, new TransactionRevertedError());
    expect(vi.mocked(reportError).mock.calls[0][1].fingerprint).toEqual([
      'transaction-reverted',
      'unknown',
      'unknown'
    ]);

    vi.mocked(reportError).mockClear();
    renderFailedFlow(supplySteps);
    expect(vi.mocked(reportError).mock.calls[0][1].fingerprint).toBeUndefined();
  });

  it('names a decoded revert on the failed step and tags it for Sentry (APP-663)', () => {
    renderFailedFlow(supplySteps, () => {}, new Error('execution reverted: LockstakeEngine/urn-unsafe'));
    // The step's own consequence still follows the reason.
    expect(
      screen.getByText(
        "Your position is below the required collateralization ratio. Add collateral or repay debt before changing your delegate. The USDS hasn't been approved."
      )
    ).toBeDefined();
    expect(screen.queryByText(/The network rolled back your transaction/)).toBeNull();
    const ctx = vi.mocked(reportError).mock.calls[0][1];
    expect(ctx.tags).toEqual({ revert_reason: 'LockstakeEngine/urn-unsafe' });
  });

  it("says the wallet didn't allow a send it refused with 4100, not that the network rolled it back", () => {
    renderFailedFlow(supplySteps, () => {}, Object.assign(new Error('Unauthorized'), { code: 4100 }));
    expect(
      screen.getByText(
        "Your wallet didn't allow this request. Reconnect it and try again. The USDS hasn't been approved."
      )
    ).toBeDefined();
    expect(screen.queryByText(/The network rolled back your transaction/)).toBeNull();
  });

  it('shows an unmapped revert reason verbatim', () => {
    renderFailedFlow(supplySteps, () => {}, new Error('execution reverted: Foo/bar'));
    expect(
      screen.getByText('The transaction would fail with "Foo/bar". The USDS hasn\'t been approved.')
    ).toBeDefined();
  });
});
