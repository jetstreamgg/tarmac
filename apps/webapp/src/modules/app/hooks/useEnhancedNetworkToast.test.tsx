import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '@lingui/core';
import { Intent } from '@/lib/enums';
import { useEnhancedNetworkToast } from './useEnhancedNetworkToast';

i18n.load('en', {});
i18n.activate('en');

const h = vi.hoisted(() => ({
  network: vi.fn(),
  cancelNetwork: vi.fn(),
  requiresMainnet: false
}));

vi.mock('../toasts/statusToasts', () => ({
  statusToasts: { network: h.network, cancelNetwork: h.cancelNetwork }
}));
vi.mock(import('@/utils'), async importOriginal => ({
  ...(await importOriginal()),
  getChainIcon: (id: number) => <span data-chain={id} />,
  isL2ChainId: (id: number) => id !== 1
}));
vi.mock('@/lib/widget-network-map', () => ({
  requiresMainnet: () => h.requiresMainnet
}));

beforeEach(() => {
  vi.useFakeTimers();
  h.requiresMainnet = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const show = (props: Parameters<ReturnType<typeof useEnhancedNetworkToast>['showNetworkToast']>[0]) => {
  const view = renderHook(() => useEnhancedNetworkToast());
  act(() => view.result.current.showNetworkToast(props));
  act(() => vi.advanceTimersByTime(700));
  return view;
};

describe('useEnhancedNetworkToast', () => {
  it('announces a change in one line, with the network icon', () => {
    show({ currentChain: { id: 8453, name: 'Base' } });
    expect(h.network).toHaveBeenCalledTimes(1);
    const content = h.network.mock.calls[0][0];
    expect(content.title).toBe('Network changed to Base');
    expect(content.icon.props['data-chain']).toBe(8453);
    expect(content.wraps).toBe(false);
    // The default one-line duration.
    expect(content.duration).toBeUndefined();
  });

  it('an automatic switch that needs no explanation reads the same', () => {
    show({
      currentChain: { id: 8453, name: 'Base' },
      currentIntent: Intent.SAVINGS_INTENT,
      isAutoSwitch: true
    });
    expect(h.network.mock.calls[0][0].title).toBe('Network changed to Base');
  });

  it('explains an automatic switch to mainnet for a mainnet-only product, wrapped and for longer', () => {
    h.requiresMainnet = true;
    show({
      currentChain: { id: 1, name: 'Ethereum' },
      currentIntent: Intent.STAKE_INTENT,
      isAutoSwitch: true
    });
    const content = h.network.mock.calls[0][0];
    expect(content.title).toBe(
      "To access Stake, you need to be on mainnet. We've switched your network automatically."
    );
    expect(content.wraps).toBe(true);
    expect(content.duration).toBe(8000);
  });

  it('a change made by the user to mainnet gets the plain line, even on a mainnet-only product', () => {
    h.requiresMainnet = true;
    show({ currentChain: { id: 1, name: 'Ethereum' }, currentIntent: Intent.STAKE_INTENT });
    expect(h.network.mock.calls[0][0].title).toBe('Network changed to Ethereum');
  });

  it('a second change before the first is handed over replaces it', () => {
    const { result } = renderHook(() => useEnhancedNetworkToast());
    act(() => {
      result.current.showNetworkToast({ currentChain: { id: 1, name: 'Ethereum' } });
      result.current.showNetworkToast({ currentChain: { id: 8453, name: 'Base' } });
    });
    act(() => vi.advanceTimersByTime(700));
    expect(h.network).toHaveBeenCalledTimes(1);
    expect(h.network.mock.calls[0][0].title).toBe('Network changed to Base');
  });

  it('unmount drops a toast that has not been shown', () => {
    const { result, unmount } = renderHook(() => useEnhancedNetworkToast());
    act(() => result.current.showNetworkToast({ currentChain: { id: 1, name: 'Ethereum' } }));
    unmount();
    act(() => vi.advanceTimersByTime(1000));
    expect(h.network).not.toHaveBeenCalled();
    expect(h.cancelNetwork).toHaveBeenCalledTimes(1);
  });
});
