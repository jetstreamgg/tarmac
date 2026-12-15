import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FALLBACK_CONFIG, UNKNOWN_COUNTRY_CODE } from '../constants';
import { GeoConfigContext } from '../context/GeoConfigContext';
import type { GeoConfigContextValue } from '../types';
import { LimitedAccessModal } from './LimitedAccessModal';

const settled = () => ({
  status: 'disconnected',
  isAuthorized: true,
  isConnectedAndAcceptedTerms: false,
  vpnIsLoading: false,
  connectModalOpen: false,
  transactionModalOpen: false
});
const h = vi.hoisted(() => ({ app: {} as Record<string, unknown> }));

vi.mock('wagmi', async importOriginal => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ status: h.app.status })
}));
vi.mock('@/modules/ui/context/ConnectedContext', () => ({
  useConnectedContext: () => ({
    isAuthorized: h.app.isAuthorized,
    isConnectedAndAcceptedTerms: h.app.isConnectedAndAcceptedTerms,
    vpnData: { vpnIsLoading: h.app.vpnIsLoading }
  })
}));
vi.mock('@/modules/ui/context/ConnectModalContext', () => ({
  useConnectModal: () => ({ isOpen: h.app.connectModalOpen })
}));
vi.mock('@/modules/ui/context/TransactionContext', () => ({
  useTransaction: () => ({ isModalOpen: h.app.transactionModalOpen })
}));

i18n.load('en', {});
i18n.activate('en');

const region = (
  countryCode: string,
  overrides: Partial<GeoConfigContextValue> = {}
): GeoConfigContextValue => ({
  config: { ...FALLBACK_CONFIG, countryCode },
  isLoading: false,
  error: null,
  isModuleEnabled: () => false,
  getModuleRestrictionReason: () => undefined,
  isRegionRestricted: true,
  isRegionVerified: countryCode !== UNKNOWN_COUNTRY_CODE,
  isCookieBannerRequired: false,
  ...overrides
});

/** Renders one page load and lets the hold before opening run out. */
const load = (geo: GeoConfigContextValue, loaderCovering = false) => {
  const tree = (nextGeo: GeoConfigContextValue, covering: boolean) => (
    <I18nProvider i18n={i18n}>
      <GeoConfigContext.Provider value={nextGeo}>
        <LimitedAccessModal loaderCovering={covering} />
      </GeoConfigContext.Provider>
    </I18nProvider>
  );
  const view = render(tree(geo, loaderCovering));
  settle();
  return {
    update: (nextGeo: GeoConfigContextValue, covering = false) => {
      view.rerender(tree(nextGeo, covering));
      settle();
    }
  };
};
const settle = () => act(() => vi.advanceTimersByTime(1000));
const modal = () => screen.queryByTestId('limited-access-modal');

describe('LimitedAccessModal', () => {
  beforeEach(() => {
    localStorage.clear();
    h.app = settled();
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('names the jurisdiction by its country code', () => {
    load(region('US'));
    expect(modal()?.textContent).toContain('your jurisdiction (identified as US)');
  });

  it('shows to a connected wallet that has accepted the terms', () => {
    Object.assign(h.app, { status: 'connected', isConnectedAndAcceptedTerms: true });
    load(region('US'));
    expect(modal()).not.toBeNull();
  });

  it.each([
    ['I understand', () => fireEvent.click(screen.getByRole('button', { name: 'I understand' }))],
    ['the close button', () => fireEvent.click(screen.getByTestId('limited-access-modal-close'))],
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })]
  ])('is dismissed by %s and stays away after a reload', (_name, dismiss) => {
    load(region('US'));
    dismiss();
    settle();
    expect(modal()).toBeNull();

    cleanup();
    load(region('US'));
    expect(modal()).toBeNull();
  });

  it('is not dismissed by a click outside', () => {
    load(region('US'));
    fireEvent.pointerDown(document.body);
    settle();
    expect(modal()).not.toBeNull();
  });

  it('shows again in another restricted country', () => {
    load(region('US'));
    fireEvent.click(screen.getByRole('button', { name: 'I understand' }));
    cleanup();

    load(region('CA'));
    expect(modal()?.textContent).toContain('identified as CA');
  });

  it.each([
    ['unrestricted', region('AR', { isRegionRestricted: false })],
    ['unverified', region(UNKNOWN_COUNTRY_CODE)],
    ['still loading', region('US', { config: undefined, isLoading: true, isRegionVerified: false })]
  ])('never shows when the region is %s', (_name, geo) => {
    load(geo);
    expect(modal()).toBeNull();
  });

  it('waits for the app loader', () => {
    const { update } = load(region('US'), true);
    expect(modal()).toBeNull();
    update(region('US'), false);
    expect(modal()).not.toBeNull();
  });

  it.each([
    ['a connection being restored', { status: 'reconnecting' }],
    ['a wallet that has not accepted the terms', { status: 'connected' }],
    ['the access block or the checks before it', { isAuthorized: false }],
    ['the IP check', { vpnIsLoading: true }],
    ['the connect modal', { connectModalOpen: true }],
    ['a transaction modal', { transactionModalOpen: true }]
  ])('waits for %s', (_name, pending) => {
    Object.assign(h.app, pending);
    const { update } = load(region('US'));
    expect(modal()).toBeNull();

    h.app = settled();
    update(region('US'));
    expect(modal()).not.toBeNull();
  });

  it('keeps Tab inside the modal', () => {
    load(region('US'));
    const close = screen.getByTestId('limited-access-modal-close');
    const understand = screen.getByRole('button', { name: 'I understand' });

    understand.focus();
    fireEvent.keyDown(understand, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(understand);
  });

  it.each([
    ['throws on every access', ['getItem', 'setItem']],
    ['throws on writes only', ['setItem']]
  ] as const)('can still be dismissed for the page when storage %s', (_name, methods) => {
    for (const method of methods) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
    }
    // A country of its own: the in-memory flag outlives the test.
    const geo = region(methods.length === 2 ? 'GB' : 'DE');
    const { update } = load(geo);
    expect(modal()).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'I understand' }));
    settle();
    expect(modal()).toBeNull();
    update(geo);
    expect(modal()).toBeNull();
  });
});
