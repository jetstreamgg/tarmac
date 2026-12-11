import { StrictMode, useEffect, useRef, type ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseError, InsufficientFundsError, TransactionExecutionError, type Call } from 'viem';
import type { TransactionStep } from '@/modules/ui/components/TransactionModal';

// APP-722 through the real sequential engine wired to the real provider: the
// wallet-facing seam (wagmi's simulate/write hooks and the receipt watcher) is
// the only thing stubbed. The write mock calls the mutation's onMutate when a
// write is handed to it, as TanStack Query does, and its `data` is the last
// settled hash: a second write that fails in the wallet reports the FIRST
// write's hash to onError, because the mutation callback closes over that data.
const wagmi = vi.hoisted(() => ({
  onMutate: undefined as undefined | ((variables?: unknown) => void),
  onWriteSuccess: undefined as undefined | ((hash: `0x${string}`) => void),
  onWriteError: undefined as undefined | ((err: Error) => void),
  writes: 0,
  mutationHash: undefined as `0x${string}` | undefined,
  receipt: { isSuccess: false, failure: null as Error | null }
}));

vi.mock('wagmi', async io => ({
  ...(await io<typeof import('wagmi')>()),
  useChainId: () => 1,
  useChains: () => [{ id: 1, name: 'Ethereum' }],
  useConnection: () => ({
    address: '0x0000000000000000000000000000000000000001',
    isConnected: true,
    chainId: 1,
    connector: undefined
  }),
  useSimulateContract: (params: { functionName?: string }) => ({
    data: { request: { functionName: params.functionName } },
    isLoading: false,
    error: null,
    refetch: async () => ({ data: { request: { functionName: params.functionName } }, error: null })
  }),
  useWriteContract: (opts: {
    mutation: {
      onMutate?: (variables?: unknown) => void;
      onSuccess?: (hash: `0x${string}`) => void;
      onError?: (err: Error) => void;
    };
  }) => {
    wagmi.onMutate = opts.mutation.onMutate;
    wagmi.onWriteSuccess = opts.mutation.onSuccess;
    wagmi.onWriteError = opts.mutation.onError;
    return {
      writeContract: (variables: unknown) => {
        wagmi.writes += 1;
        wagmi.onMutate?.(variables);
      },
      error: null,
      data: wagmi.mutationHash,
      variables: undefined,
      isPending: false,
      reset: vi.fn()
    };
  }
}));
vi.mock('@/hooks/shared/useTransactionOutcome', async io => ({
  ...(await io<typeof import('@/hooks/shared/useTransactionOutcome')>()),
  useTransactionOutcome: () => ({
    isPending: false,
    isSuccess: wagmi.receipt.isSuccess,
    failure: wagmi.receipt.failure,
    receipt: undefined
  })
}));
vi.mock('@/hooks/shared/useWaitForSafeTxHash', () => ({
  useWaitForSafeTxHash: () => ({ transactionHash: undefined, isSafeApp: false })
}));

vi.mock('@/modules/ui/context/NetworkSwitchContext', () => ({
  useNetworkSwitch: () => ({
    handleSwitchChain: vi.fn(),
    isSwitchPending: false,
    switchVariables: undefined,
    canSwitchChain: true
  })
}));
vi.mock('@/hooks', async io => ({
  ...(await io<typeof import('@/hooks')>()),
  useIsSafeWallet: () => false,
  useIsBatchSupported: () => ({ data: false })
}));
vi.mock('@/modules/ui/hooks/useBatchToggle', () => ({ useBatchToggle: () => [false, () => {}] }));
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
import { useSequentialTransactionFlow } from '@/hooks/shared/useSequentialTransactionFlow';
import { TransactionRevertedError } from '@/hooks/shared/useTransactionOutcome';

i18n.load('en', {});
i18n.activate('en');

const call = (functionName: string) =>
  ({ to: '0x0000000000000000000000000000000000000002', abi: [], functionName, args: [] }) as unknown as Call;
const CALLS = [call('approve'), call('supply')];
const STEPS: TransactionStep[] = [
  { label: 'Approve', tokenSymbol: 'USDS', failureDetail: "The USDS hasn't been approved." },
  { label: 'Supply', tokenSymbol: 'USDS', failureDetail: "The USDS hasn't been supplied." }
];
const NOT_CONFIRMED_SENT =
  "Your wallet didn't confirm the transaction was sent. Check your wallet's activity before trying again.";

// The caller's gate, read on every render; a Retry after it closed is refused by the engine.
let engineEnabled = true;

function SupplyFlow() {
  const { launch, txCallbacks } = useTransaction();
  const flow = useSequentialTransactionFlow({ calls: CALLS, enabled: engineEnabled, ...txCallbacks });
  const flowRef = useRef(flow);
  useEffect(() => {
    flowRef.current = flow;
  });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    launch({
      title: 'Supply USDS',
      usdValue: 0,
      supportedChainIds: [1],
      steps: STEPS,
      onConfirm: () => flowRef.current.execute()
    });
  }, [launch]);
  return null;
}

const tree = () => (
  <StrictMode>
    <I18nProvider i18n={i18n}>
      <TransactionProvider>
        <SupplyFlow />
      </TransactionProvider>
    </I18nProvider>
  </StrictMode>
);

// Confirm, the wallet sends the approve, and it mines: the engine hands the supply to the wallet.
function approveMined() {
  const view = render(tree());
  fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
  expect(wagmi.writes).toBe(1);
  act(() => {
    wagmi.mutationHash = '0xapprove';
    wagmi.onWriteSuccess?.('0xapprove');
  });
  view.rerender(tree());
  act(() => {
    wagmi.receipt = { isSuccess: true, failure: null };
  });
  view.rerender(tree());
  expect(wagmi.writes).toBe(2);
  wagmi.receipt = { isSuccess: false, failure: null };
  return view;
}

describe('sequential run, a later write the wallet never sent (APP-722)', () => {
  beforeEach(() => {
    engineEnabled = true;
    wagmi.writes = 0;
    wagmi.mutationHash = undefined;
    wagmi.receipt = { isSuccess: false, failure: null };
  });
  afterEach(() => vi.clearAllMocks());

  const badge = () => screen.getByTestId('transaction-status-badge').textContent;

  it('step 1: an approve prompt that expires reads as not confirmed, never "not sent"', () => {
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    expect(wagmi.writes).toBe(1);
    act(() =>
      wagmi.onWriteError?.(Object.assign(new Error('Request expired. Please try again.'), { code: 8000 }))
    );

    expect(screen.getByText('Approve not confirmed')).toBeDefined();
    expect(screen.getByText(NOT_CONFIRMED_SENT)).toBeDefined();
    expect(badge()).toContain('Not confirmed');
    expect(screen.getByRole('heading', { name: 'Transaction not confirmed' })).toBeDefined();
    expect(screen.queryByText(/not sent|Not sent|Nothing was sent|rolled back/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('step 2+: a supply prompt that expires after the approve mined reads as not confirmed, not rolled back', () => {
    approveMined();

    // WalletConnect's expiry. The mutation's data is still the approve's hash.
    act(() =>
      wagmi.onWriteError?.(Object.assign(new Error('Request expired. Please try again.'), { code: 8000 }))
    );

    expect(screen.getByText('Approve')).toBeDefined();
    expect(screen.getByText('Supply not confirmed')).toBeDefined();
    expect(screen.getByText(NOT_CONFIRMED_SENT)).toBeDefined();
    expect(badge()).toContain('Not confirmed');
    expect(screen.getByRole('heading', { name: 'Transaction not confirmed' })).toBeDefined();
    expect(screen.queryByText(/not sent|Not sent|Nothing was sent|rolled back/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('a Retry the engine refuses before any write is certainly not sent, and not a rollback', () => {
    const view = approveMined();
    act(() => wagmi.onWriteError?.(new Error('Request expired. Please try again.')));

    // The caller's gate closed meanwhile: the engine refuses the Retry synchronously.
    engineEnabled = false;
    view.rerender(tree());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(wagmi.writes).toBe(2);

    // Nothing reached the wallet this attempt, so "not sent" is certain; the
    // approve went through, so it doesn't say nothing was sent.
    expect(screen.getByText('Supply not sent')).toBeDefined();
    expect(screen.getByText('The transaction could not be sent.')).toBeDefined();
    expect(badge()).toContain('Not sent');
    expect(screen.getByRole('heading', { name: 'Transaction not sent' })).toBeDefined();
    expect(screen.queryByText(/not confirmed|Nothing was sent|rolled back/i)).toBeNull();
  });

  it('step 2+: a supply the node refuses for insufficient funds is not sent, with its own copy', () => {
    approveMined();

    // The node answers the supply's eth_sendTransaction with -32000; viem types it.
    act(() =>
      wagmi.onWriteError?.(
        new TransactionExecutionError(
          new InsufficientFundsError({ cause: new BaseError('insufficient funds for gas * price + value') }),
          { account: null }
        )
      )
    );

    expect(screen.getByText('Approve')).toBeDefined();
    expect(screen.getByText('Supply not sent')).toBeDefined();
    expect(
      screen.getByText("Your wallet doesn't have enough ETH to pay the network fee. Add ETH and try again.")
    ).toBeDefined();
    expect(badge()).toContain('Not sent');
    expect(screen.getByRole('heading', { name: 'Transaction not sent' })).toBeDefined();
    // The approve went through, so nothing says nothing was sent.
    expect(screen.queryByText(/not confirmed|Nothing was sent|rolled back/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('control: a supply the wallet sent and the network reverted keeps the rollback copy', () => {
    const view = approveMined();
    act(() => {
      wagmi.mutationHash = '0xsupply';
      wagmi.onWriteSuccess?.('0xsupply');
    });
    view.rerender(tree());
    act(() => {
      wagmi.receipt = { isSuccess: false, failure: new TransactionRevertedError() };
    });
    view.rerender(tree());

    expect(screen.getByText('Supply failed')).toBeDefined();
    expect(
      screen.getByText("The network rolled back your transaction. The USDS hasn't been supplied.")
    ).toBeDefined();
    expect(screen.queryByText(/not sent|not confirmed/i)).toBeNull();
  });
});
