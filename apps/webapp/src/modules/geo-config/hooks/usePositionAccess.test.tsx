import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProductAccess } from './useProductAccess';

const h = vi.hoisted(() => ({
  isConnected: true,
  status: 'connected',
  isLoading: false,
  restricted: true
}));

vi.mock('wagmi', async importOriginal => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return { ...actual, useConnection: () => ({ isConnected: h.isConnected, status: h.status }) };
});
vi.mock('./useGeoConfig', () => ({
  useGeoConfig: () => ({ isLoading: h.isLoading, isModuleEnabled: () => !h.restricted })
}));

import { usePositionAccess } from './usePositionAccess';

const access = (hasPosition: boolean | undefined): ProductAccess =>
  renderHook(() => usePositionAccess('savings', hasPosition)).result.current;

describe('usePositionAccess', () => {
  beforeEach(() => {
    h.isConnected = true;
    h.status = 'connected';
    h.isLoading = false;
    h.restricted = true;
  });

  it('follows the position once it is read', () => {
    expect(access(true)).toBe('withdraw-only');
    expect(access(false)).toBe('view-only');
  });

  it('does not call a connected user view only before their balance is read', () => {
    expect(access(undefined)).toBe('loading');
  });

  it.each(['disconnected', 'connecting'])('asks for a wallet while %s', status => {
    h.isConnected = false;
    h.status = status;
    expect(access(undefined)).toBe('connect-wallet');
    h.restricted = false;
    expect(access(undefined)).toBe('full');
  });

  it('waits for a saved wallet to reconnect', () => {
    h.isConnected = false;
    h.status = 'reconnecting';
    expect(access(undefined)).toBe('loading');
  });

  it('never waits on the position where the region is unrestricted', () => {
    h.restricted = false;
    expect(access(undefined)).toBe('full');
  });

  it('is loading until the region is known', () => {
    h.isLoading = true;
    expect(access(true)).toBe('loading');
  });
});
