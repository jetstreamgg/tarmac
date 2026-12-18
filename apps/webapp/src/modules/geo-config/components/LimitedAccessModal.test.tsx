import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FALLBACK_CONFIG, UNKNOWN_COUNTRY_CODE } from '../constants';
import { GeoConfigContext } from '../context/GeoConfigContext';
import type { GeoConfigContextValue } from '../types';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { hasDismissedLimitedAccess } from '../limitedAccessStorage';
import { clearLimitedAccessInfoRequest, limitedAccessLearnMoreProps } from '../limitedAccessInfo';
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

/**
 * A page around the modal: a restriction's "Learn more", and optionally another
 * modal (`other`) or a drawer holding a second "Learn more" (`drawer`).
 */
const loadPage = (
  geo: GeoConfigContextValue,
  first: { other?: boolean; drawer?: boolean; onDrawerChange?: (open: boolean) => void } = {}
) => {
  const tree = ({ other = false, drawer = false, onDrawerChange = () => {} }: typeof first) => (
    <I18nProvider i18n={i18n}>
      <GeoConfigContext.Provider value={geo}>
        <button {...limitedAccessLearnMoreProps}>Learn more</button>
        <Dialog open={other}>
          <DialogContent aria-describedby={undefined} data-testid="other-modal">
            <DialogTitle>Another modal</DialogTitle>
          </DialogContent>
        </Dialog>
        <Sheet open={drawer} onOpenChange={onDrawerChange}>
          <SheetContent aria-describedby={undefined} data-testid="drawer">
            <SheetTitle>Account</SheetTitle>
            <button {...limitedAccessLearnMoreProps}>Learn more in the drawer</button>
          </SheetContent>
        </Sheet>
        <LimitedAccessModal loaderCovering={false} />
      </GeoConfigContext.Provider>
    </I18nProvider>
  );
  const view = render(tree(first));
  settle();
  return {
    update: (next: typeof first = {}) => {
      view.rerender(tree(next));
      settle();
    }
  };
};
const learnMore = () => screen.getByRole('button', { name: 'Learn more' });
const understand = () => screen.queryByRole('button', { name: 'I understand' });
/** Dismisses the automatic modal, as a returning user has. */
const seen = (countryCode: string) => {
  load(region(countryCode));
  fireEvent.click(screen.getByRole('button', { name: 'I understand' }));
  settle();
  cleanup();
};

describe('LimitedAccessModal', () => {
  beforeEach(() => {
    localStorage.clear();
    clearLimitedAccessInfoRequest();
    h.app = settled();
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('beside another modal', () => {
    it('waits behind any other open modal, then takes its turn', () => {
      const { update } = loadPage(region('US'), { other: true });
      expect(screen.getByTestId('other-modal')).toBeTruthy();
      expect(modal()).toBeNull();

      update({ other: false });
      expect(screen.queryByTestId('other-modal')).toBeNull();
      expect(modal()).not.toBeNull();
    });

    it('waits behind an open drawer too', () => {
      const { update } = loadPage(region('US'), { drawer: true });
      expect(modal()).toBeNull();
      update({ drawer: false });
      expect(modal()).not.toBeNull();
    });

    it('steps aside, unspent, when another modal opens over it', () => {
      const { update } = loadPage(region('US'));
      expect(modal()).not.toBeNull();

      update({ other: true });
      expect(screen.getByTestId('other-modal')).toBeTruthy();
      expect(modal()).toBeNull();
      expect(hasDismissedLimitedAccess('US')).toBe(false);

      update({ other: false });
      expect(modal()).not.toBeNull();
      expect(understand()).not.toBeNull();
    });
  });

  describe('opened from Learn more', () => {
    it('opens without "I understand" for a user who has already seen it', () => {
      seen('US');
      loadPage(region('US'));
      expect(modal()).toBeNull();

      fireEvent.click(learnMore());
      settle();
      expect(modal()?.textContent).toContain('your jurisdiction (identified as US)');
      expect(understand()).toBeNull();
      expect(screen.getByTestId('limited-access-modal-close')).toBeTruthy();
    });

    it.each([
      ['the close button', () => fireEvent.click(screen.getByTestId('limited-access-modal-close'))],
      ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
      [
        'a click outside',
        () => {
          const scrim = document.querySelector('[data-state="open"].fixed.inset-0') ?? document.body;
          fireEvent.pointerDown(scrim);
          fireEvent.mouseDown(scrim);
          fireEvent.click(scrim);
        }
      ]
    ])('closes with %s, and opens again when asked', (_name, close) => {
      seen('US');
      loadPage(region('US'));
      fireEvent.click(learnMore());
      settle();
      expect(modal()).not.toBeNull();

      close();
      settle();
      expect(modal()).toBeNull();

      fireEvent.click(learnMore());
      settle();
      expect(modal()).not.toBeNull();
    });

    it('moves focus into the modal and back to the Learn more that opened it', () => {
      seen('US');
      loadPage(region('US'));
      learnMore().focus();
      fireEvent.click(learnMore());
      settle();
      expect(modal()?.contains(document.activeElement)).toBe(true);

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      settle();
      expect(document.activeElement).toBe(learnMore());
    });

    // The automatic modal is due but still waiting (a wallet is reconnecting).
    it('counts as seen, so the automatic modal does not follow it', () => {
      h.app.status = 'reconnecting';
      const { update } = loadPage(region('US'));
      expect(modal()).toBeNull();

      fireEvent.click(learnMore());
      settle();
      expect(screen.getAllByTestId('limited-access-modal')).toHaveLength(1);
      expect(understand()).toBeNull();

      fireEvent.click(screen.getByTestId('limited-access-modal-close'));
      settle();
      expect(hasDismissedLimitedAccess('US')).toBe(true);

      h.app = settled();
      update();
      expect(modal()).toBeNull();
      cleanup();
      load(region('US'));
      expect(modal()).toBeNull();
    });

    it('names no jurisdiction when the region could not be verified, and records nothing', () => {
      loadPage(region(UNKNOWN_COUNTRY_CODE));
      expect(modal()).toBeNull();

      fireEvent.click(learnMore());
      settle();
      const text = modal()?.textContent ?? '';
      expect(text).toContain("We couldn't verify your region, so Earn products are unavailable.");
      expect(text).not.toContain('identified as');
      expect(text).not.toContain('Limited access in your jurisdiction');
      expect(text).not.toContain(UNKNOWN_COUNTRY_CODE);
      expect(understand()).toBeNull();

      fireEvent.click(screen.getByTestId('limited-access-modal-close'));
      settle();
      expect(modal()).toBeNull();
      expect(localStorage.length).toBe(0);

      // A region verified later still gets its automatic modal.
      cleanup();
      load(region('US'));
      expect(understand()).not.toBeNull();
    });

    it('opens once the drawer it was asked from has closed, never on top of it', () => {
      seen('US');
      const onDrawerChange = vi.fn();
      const { update } = loadPage(region('US'), { drawer: true, onDrawerChange });

      fireEvent.click(screen.getByRole('button', { name: 'Learn more in the drawer' }));
      expect(modal()).toBeNull();

      update({ drawer: false });
      expect(screen.queryByTestId('drawer')).toBeNull();
      expect(modal()).not.toBeNull();
      expect(understand()).toBeNull();
    });

    it('lapses when another modal keeps it waiting, instead of coming up later', () => {
      seen('US');
      const { update } = loadPage(region('US'), { other: true });
      act(() => limitedAccessLearnMoreProps.onClick());
      settle();
      expect(modal()).toBeNull();

      update({ other: false });
      expect(modal()).toBeNull();
    });

    it('steps aside for a modal that opens over it, and does not come back', () => {
      seen('US');
      const { update } = loadPage(region('US'));
      fireEvent.click(learnMore());
      settle();
      expect(modal()).not.toBeNull();

      update({ other: true });
      expect(modal()).toBeNull();
      update({ other: false });
      expect(modal()).toBeNull();
    });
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
