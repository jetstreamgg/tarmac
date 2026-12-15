/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toLaunchResult, useBatchSupportPending, useShouldUseBatch } from './engineLaunch';

const mocks = vi.hoisted(() => ({
  enabled: true,
  isLoading: true,
  supported: undefined as boolean | undefined
}));

vi.mock('@/hooks', () => ({
  useIsBatchSupported: () => ({ data: mocks.supported, isLoading: mocks.isLoading })
}));
vi.mock('@/modules/ui/hooks/useBatchToggle', () => ({ useBatchToggle: () => [mocks.enabled] }));

const read = () =>
  renderHook(() => ({ pending: useBatchSupportPending(), batch: useShouldUseBatch() })).result.current;

describe('useBatchSupportPending', () => {
  beforeEach(() => Object.assign(mocks, { enabled: true, isLoading: true, supported: undefined }));

  it('is pending while the probe is out for a user who opted into batching', () => {
    expect(read()).toEqual({ pending: true, batch: false });
    Object.assign(mocks, { isLoading: false, supported: true });
    expect(read()).toEqual({ pending: false, batch: true });
  });

  it('settles on one call at a time once the probe answers no or fails', () => {
    Object.assign(mocks, { isLoading: false, supported: undefined });
    expect(read()).toEqual({ pending: false, batch: false });
  });

  it('never waits for a user who turned batching off', () => {
    mocks.enabled = false;
    expect(read()).toEqual({ pending: false, batch: false });
  });
});

describe('toLaunchResult', () => {
  const engine = { execute: () => undefined, prepared: false, isLoading: false };

  it('keeps a past write error out of prepareError (APP-607)', () => {
    const rejection = new Error('User rejected the request.');
    const result = toLaunchResult({ ...engine, error: rejection, prepareError: null }, []);
    expect(result.error).toBe(rejection);
    expect(result.prepareError).toBeNull();
  });

  it('reports a failed simulation as both the error and the prepare error', () => {
    const simulation = new Error('execution reverted');
    const result = toLaunchResult({ ...engine, error: null, prepareError: simulation }, []);
    expect(result.error).toBe(simulation);
    expect(result.prepareError).toBe(simulation);
  });
});
