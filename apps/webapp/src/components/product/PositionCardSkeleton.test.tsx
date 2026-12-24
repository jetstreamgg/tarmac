import { cleanup, render } from '@testing-library/react';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POSITION_RETRY_MS, PositionCardError, PositionCardSkeleton } from './PositionCardSkeleton';

i18n.load('en', {});
i18n.activate('en');

const renderError = (onRetry: () => void) =>
  render(
    <I18nProvider i18n={i18n}>
      <PositionCardError onRetry={onRetry} />
    </I18nProvider>
  );

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('PositionCardError', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    setHidden(false);
    vi.useRealTimers();
  });

  it('retries the read at a fixed pace while it shows, not at once', () => {
    const onRetry = vi.fn();
    renderError(onRetry);

    // The reads' own retries have only just run out.
    expect(onRetry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(POSITION_RETRY_MS - 1);
    expect(onRetry).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(POSITION_RETRY_MS * 3);
    expect(onRetry).toHaveBeenCalledTimes(4);
  });

  it('stops once the card is gone', () => {
    const onRetry = vi.fn();
    const { unmount } = renderError(onRetry);
    vi.advanceTimersByTime(POSITION_RETRY_MS);
    expect(onRetry).toHaveBeenCalledTimes(1);

    unmount();
    vi.advanceTimersByTime(POSITION_RETRY_MS * 5);
    setHidden(false);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('calls the latest retry without restarting the pace', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderError(first);
    vi.advanceTimersByTime(POSITION_RETRY_MS - 1);
    rerender(
      <I18nProvider i18n={i18n}>
        <PositionCardError onRetry={second} />
      </I18nProvider>
    );
    vi.advanceTimersByTime(1);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  // A refetch cancels the one before it: a slow read must be left to finish.
  it('skips a tick while the retry it started is still in flight', async () => {
    let finish = () => {};
    const onRetry = vi.fn(() => new Promise<void>(resolve => (finish = resolve)));
    renderError(onRetry);

    vi.advanceTimersByTime(POSITION_RETRY_MS * 3);
    expect(onRetry).toHaveBeenCalledTimes(1);

    finish();
    await vi.advanceTimersByTimeAsync(POSITION_RETRY_MS);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('retries again after a retry that rejected', async () => {
    const onRetry = vi.fn(() => Promise.reject(new Error('read failed')));
    renderError(onRetry);

    await vi.advanceTimersByTimeAsync(POSITION_RETRY_MS * 2);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('waits while the tab is hidden, and retries when it is shown again', () => {
    const onRetry = vi.fn();
    renderError(onRetry);

    setHidden(true);
    vi.advanceTimersByTime(POSITION_RETRY_MS * 3);
    expect(onRetry).not.toHaveBeenCalled();

    setHidden(false);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('PositionCardSkeleton', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('sets no timer: a read that has not failed is not polled', () => {
    vi.useFakeTimers();
    render(<PositionCardSkeleton />);
    expect(vi.getTimerCount()).toBe(0);
  });
});
