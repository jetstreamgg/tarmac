import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockToast = vi.hoisted(() => vi.fn<(content: unknown, options: { id: string }) => void>());
vi.mock('@/components/ui/use-toast', () => ({ toast: { dismiss: vi.fn() }, toastWithClose: mockToast }));
vi.mock('@/lib/navigation', () => ({ useAppNavigate: () => mockNavigate }));
vi.mock('@/modules/upgrade/hooks/useUpgradeModal', () => ({ useUpgradeModal: () => ({ open: vi.fn() }) }));
vi.mock('wagmi', () => ({ useConnection: () => ({ connector: { id: 'walletConnect' } }) }));
vi.mock('@/hooks', () => ({ useIsSafeWallet: () => true }));
const mockNavigate = vi.fn();

import { useGovernanceMigrationToast } from './useGovernanceMigrationToast';
import { useSafeAppNotification } from './useSafeAppNotification';
import { useSealEnginePositionToast } from './useSealEnginePositionToast';
import { useSpkStakingRewardsToast } from './useSpkStakingRewardsToast';
import { useUsdsSkyRewardsToast } from './useUsdsSkyRewardsToast';

const mount = (useToast: (enabled: boolean) => void, enabled: boolean) => {
  const { rerender, unmount } = renderHook(({ enabled }) => useToast(enabled), {
    initialProps: { enabled }
  });
  return { setEnabled: (next: boolean) => rerender({ enabled: next }), unmount };
};
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

// What has shown is kept for the life of the page, so each toast gets one test.
describe('page-load toasts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    mockToast.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each([
    ['governance-migration-toast', useGovernanceMigrationToast],
    ['spk-staking-rewards-toast', useSpkStakingRewardsToast],
    ['usds-sky-rewards-toast', useUsdsSkyRewardsToast],
    ['seal-engine-position-toast', useSealEnginePositionToast]
  ])('%s still shows after being held before it fired, then never again', (id, useToast) => {
    const { setEnabled, unmount } = mount(useToast, true);
    wait(500);
    setEnabled(false);
    wait(5000);
    expect(mockToast).not.toHaveBeenCalled();

    setEnabled(true);
    wait(1000);
    expect(mockToast).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ id }));

    setEnabled(false);
    setEnabled(true);
    wait(5000);
    // Leaving for a page outside the shell and coming back remounts the hooks.
    unmount();
    mount(useToast, true);
    wait(5000);
    expect(mockToast).toHaveBeenCalledOnce();
  });

  it('the Safe toast waits while held, then shows once even if it was never closed', () => {
    const { setEnabled } = mount(useSafeAppNotification, false);
    expect(mockToast).not.toHaveBeenCalled();

    setEnabled(true);
    setEnabled(false);
    setEnabled(true);
    expect(localStorage.getItem('safe-wallet-toast-dismissed')).toBeNull();
    expect(mockToast).toHaveBeenCalledOnce();
  });
});
