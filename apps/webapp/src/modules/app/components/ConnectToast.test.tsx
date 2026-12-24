import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '@lingui/core';
import { CONNECT_TOAST_POSITIONS_CAP_MS, ConnectToast, connectToastKind } from './ConnectToast';

i18n.load('en', {});
i18n.activate('en');

type ConnectionHandlers = {
  onConnect?: (data: { isReconnected: boolean }) => void;
  onDisconnect?: () => void;
};

const h = vi.hoisted(() => ({
  handlers: {} as ConnectionHandlers,
  earnAccess: 'restricted' as 'loading' | 'open' | 'restricted',
  acceptedTerms: true,
  hasPosition: undefined as boolean | undefined,
  isPositionsError: false,
  marketplaceReads: 0,
  connectStarted: vi.fn(),
  connectSettled: vi.fn()
}));

vi.mock('wagmi', () => ({
  useConnectionEffect: (handlers: ConnectionHandlers) => {
    h.handlers = handlers;
  }
}));
vi.mock('@/hooks/earn/useEarnMarketplace', () => ({
  useEarnMarketplace: () => {
    h.marketplaceReads += 1;
    return { hasPosition: h.hasPosition, isPositionsError: h.isPositionsError };
  }
}));
vi.mock('@/modules/portfolio/hooks/useSupplyAccess', () => ({
  useSupplyAccess: () => ({ earnAccess: h.earnAccess })
}));
vi.mock('@/modules/ui/context/ConnectedContext', () => ({
  useConnectedContext: () => ({ isConnectedAndAcceptedTerms: h.acceptedTerms })
}));
vi.mock('@/modules/icons', () => ({ NoResults: () => null }));
vi.mock('../toasts/statusToasts', () => ({
  statusToasts: { connectStarted: h.connectStarted, connectSettled: h.connectSettled }
}));

const connectWallet = (isReconnected = false) => act(() => h.handlers.onConnect?.({ isReconnected }));
const settledTitles = () => h.connectSettled.mock.calls.map(([content]) => content?.title ?? null);

beforeEach(() => {
  vi.useFakeTimers();
  h.earnAccess = 'restricted';
  h.acceptedTerms = true;
  h.hasPosition = undefined;
  h.isPositionsError = false;
  h.marketplaceReads = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('connectToastKind', () => {
  it('is withdraw only with a position, even when another source failed', () => {
    expect(connectToastKind({ hasPosition: true, isPositionsError: true })).toBe('withdraw-only');
  });
  it('is view only when every balance was read and none is held', () => {
    expect(connectToastKind({ hasPosition: false, isPositionsError: false })).toBe('view-only');
  });
  it('waits while the positions are unknown, and gives up when they cannot be read', () => {
    expect(connectToastKind({ hasPosition: undefined, isPositionsError: false })).toBe('pending');
    expect(connectToastKind({ hasPosition: undefined, isPositionsError: true })).toBe('none');
  });
});

describe('ConnectToast', () => {
  it('tells a restricted holder the wallet is withdraw only', () => {
    h.hasPosition = true;
    render(<ConnectToast />);
    connectWallet();
    expect(h.connectStarted).toHaveBeenCalledTimes(1);
    expect(settledTitles()).toEqual(['Wallet connected. Earn is withdraw only']);
  });

  it('tells a restricted wallet without a position it is view only', () => {
    h.hasPosition = false;
    render(<ConnectToast />);
    connectWallet();
    expect(settledTitles()).toEqual(['Wallet connected. Earn is view only']);
  });

  it('waits for the positions, and never says view only before they are known', () => {
    const { rerender } = render(<ConnectToast />);
    connectWallet();
    expect(h.connectSettled).not.toHaveBeenCalled();

    h.hasPosition = true;
    rerender(<ConnectToast />);
    expect(settledTitles()).toEqual(['Wallet connected. Earn is withdraw only']);
  });

  it('shows nothing when the positions cannot be read', () => {
    h.isPositionsError = true;
    render(<ConnectToast />);
    connectWallet();
    expect(settledTitles()).toEqual([null]);
  });

  it('gives up on positions that never load', () => {
    render(<ConnectToast />);
    connectWallet();
    act(() => vi.advanceTimersByTime(CONNECT_TOAST_POSITIONS_CAP_MS - 1));
    expect(h.connectSettled).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(settledTitles()).toEqual([null]);
  });

  it('says nothing on a reload that restores a saved connection', () => {
    h.hasPosition = true;
    render(<ConnectToast />);
    connectWallet(true);
    expect(h.connectStarted).not.toHaveBeenCalled();
    expect(h.connectSettled).not.toHaveBeenCalled();
    expect(h.marketplaceReads).toBe(0);
  });

  it('says nothing outside a restricted region, without reading positions, on every connect', () => {
    h.earnAccess = 'open';
    h.hasPosition = true;
    render(<ConnectToast />);
    connectWallet();
    connectWallet();
    expect(settledTitles()).toEqual([null, null]);
    expect(h.marketplaceReads).toBe(0);
  });

  it('waits for the region lookup', () => {
    h.earnAccess = 'loading';
    h.hasPosition = false;
    const { rerender } = render(<ConnectToast />);
    connectWallet();
    expect(h.connectSettled).not.toHaveBeenCalled();

    h.earnAccess = 'restricted';
    rerender(<ConnectToast />);
    expect(settledTitles()).toEqual(['Wallet connected. Earn is view only']);
  });

  it('waits for the terms to be accepted', () => {
    h.acceptedTerms = false;
    h.hasPosition = false;
    const { rerender } = render(<ConnectToast />);
    connectWallet();
    expect(h.connectSettled).not.toHaveBeenCalled();

    h.acceptedTerms = true;
    rerender(<ConnectToast />);
    expect(settledTitles()).toEqual(['Wallet connected. Earn is view only']);
  });

  it('settles once per connection, and drops the decision on disconnect', () => {
    h.hasPosition = false;
    const { rerender } = render(<ConnectToast />);
    connectWallet();
    rerender(<ConnectToast />);
    expect(h.connectSettled).toHaveBeenCalledTimes(1);

    connectWallet();
    act(() => h.handlers.onDisconnect?.());
    expect(settledTitles()).toEqual([
      'Wallet connected. Earn is view only',
      'Wallet connected. Earn is view only',
      null
    ]);
  });
});
