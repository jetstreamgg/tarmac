import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { clearEligibilityInfoRequest, eligibilityInfoButtonProps } from '@/hooks/ui/useEligibilityInfo';
import { FALLBACK_CONFIG } from '../constants';
import { GeoConfigContext } from '../context/GeoConfigContext';
import type { GeoConfigContextValue } from '../types';
import { EligibilityModal } from './EligibilityModal';
import { LimitedAccessModal } from './LimitedAccessModal';

const h = vi.hoisted(() => ({ connectModalOpen: false, transactionModalOpen: false }));

vi.mock('wagmi', async importOriginal => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ status: 'disconnected' })
}));
vi.mock('@/modules/ui/context/ConnectedContext', () => ({
  useConnectedContext: () => ({
    isAuthorized: true,
    isConnectedAndAcceptedTerms: false,
    vpnData: { vpnIsLoading: false }
  })
}));
vi.mock('@/modules/ui/context/ConnectModalContext', () => ({
  useConnectModal: () => ({ isOpen: h.connectModalOpen })
}));
vi.mock('@/modules/ui/context/TransactionContext', () => ({
  useTransaction: () => ({ isModalOpen: h.transactionModalOpen })
}));

i18n.load('en', {});
i18n.activate('en');

const geo = (restricted: boolean): GeoConfigContextValue => ({
  config: { ...FALLBACK_CONFIG, countryCode: restricted ? 'US' : 'PT' },
  isLoading: false,
  error: null,
  isModuleEnabled: () => !restricted,
  getModuleRestrictionReason: () => undefined,
  isRegionRestricted: restricted,
  isRegionVerified: true,
  isCookieBannerRequired: false
});

/** A page with an "Eligibility" button, both region modals and, optionally, another modal. */
const loadPage = (first: { restricted?: boolean; other?: boolean; loaderCovering?: boolean } = {}) => {
  const tree = ({ restricted = false, other = false, loaderCovering = false }: typeof first) => (
    <I18nProvider i18n={i18n}>
      <GeoConfigContext.Provider value={geo(restricted)}>
        <button {...eligibilityInfoButtonProps}>Eligibility</button>
        <Dialog open={other}>
          <DialogContent aria-describedby={undefined} data-testid="other-modal">
            <DialogTitle>Another modal</DialogTitle>
          </DialogContent>
        </Dialog>
        <LimitedAccessModal loaderCovering={loaderCovering} />
        <EligibilityModal loaderCovering={loaderCovering} />
      </GeoConfigContext.Provider>
    </I18nProvider>
  );
  const view = render(tree(first));
  return { update: (next: typeof first = {}) => view.rerender(tree(next)) };
};

const modal = () => screen.queryByTestId('eligibility-modal');
const limitedAccessModal = () => screen.queryByTestId('limited-access-modal');
const openModal = () => fireEvent.click(screen.getByRole('button', { name: 'Eligibility' }));
/** The tab's content, once the previous tab's has left. */
const panel = async () => {
  await waitFor(() =>
    expect(screen.getByTestId('eligibility-modal-panel').querySelectorAll('[data-step]')).toHaveLength(1)
  );
  return within(screen.getByTestId('eligibility-modal-panel'));
};
const selectTab = (name: string) => {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
};
const items = (list: HTMLElement) =>
  within(list)
    .getAllByRole('listitem')
    .map(item => item.textContent);

const ALL_UNAVAILABLE = [
  'Browse products and rates',
  'Supply assets to Earn products',
  'Stake SKY',
  'Convert and bridge stablecoins'
];

describe('EligibilityModal', () => {
  beforeEach(() => {
    localStorage.clear();
    clearEligibilityInfoRequest();
    h.connectModalOpen = false;
    h.transactionModalOpen = false;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('stays closed until asked for, in any region', () => {
    loadPage();
    expect(modal()).toBeNull();
  });

  it('opens on General, with four tabs, no visible title and no confirm button', async () => {
    loadPage();
    openModal();

    expect(modal()).not.toBeNull();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'General',
      'US',
      'UK',
      'Sanctioned'
    ]);
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('dialog', { name: 'Eligibility' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Eligibility' }).className).toContain('sr-only');
    // The close control and the tabs are the only buttons.
    expect(within(modal()!).getAllByRole('button')).toHaveLength(1);

    const general = await panel();
    expect(general.getByText(/We do not custody your assets\./)).toBeTruthy();
    expect(general.getByText(/Get independent legal advice if you are unsure\./)).toBeTruthy();
    expect(
      general.getByText(/see our Terms of Use for all prohibited jurisdictions\. Do not use a VPN/)
    ).toBeTruthy();
  });

  it('links the Terms of Use eligibility section, in a new tab, on General only', async () => {
    loadPage();
    openModal();

    const terms = (await panel()).getByRole('link', { name: 'Terms of Use' });
    expect(terms.getAttribute('href')).toBe(
      'https://docs.sky.money/legal/skybase-international/terms-of-use#eligibility'
    );
    expect(terms.getAttribute('target')).toBe('_blank');

    for (const name of ['US', 'UK', 'Sanctioned']) {
      selectTab(name);
      expect((await panel()).queryByRole('link', { name: 'Terms of Use' })).toBeNull();
    }

    selectTab('General');
    expect((await panel()).getByRole('link', { name: 'Terms of Use' })).toBeTruthy();
  });

  it('US: Earn supply is unavailable, the rest available', async () => {
    loadPage();
    openModal();
    selectTab('US');

    const us = await panel();
    expect(
      us.getByText(
        'Earn products on Sky.money are unavailable to anyone located, resident or established in the United States. You can still withdraw from positions you already hold, and use the features below.'
      )
    ).toBeTruthy();
    expect(items(us.getByTestId('access-list-available'))).toEqual([
      'Browse products and rates',
      'Stake SKY',
      'Convert and bridge stablecoins',
      'Withdraw assets from existing positions'
    ]);
    expect(items(us.getByTestId('access-list-unavailable'))).toEqual(['Supply assets to Earn products']);
    expect(us.getByText('Available')).toBeTruthy();
    expect(us.getByText('Unavailable')).toBeTruthy();
  });

  it.each([
    ['UK', 'Sky.money is unavailable to anyone located, resident or established in the United Kingdom.'],
    [
      'Sanctioned',
      'Sky.money is unavailable to anyone located, resident or established in a sanctioned country or region, or anyone subject to sanctions imposed by the US, EU, UK, UN or Cayman Islands.'
    ]
  ])('%s: everything is unavailable', async (name, copy) => {
    loadPage();
    openModal();
    selectTab(name);

    const region = await panel();
    expect(region.getByText(copy)).toBeTruthy();
    expect(region.queryByTestId('access-list-available')).toBeNull();
    expect(items(region.getByTestId('access-list-unavailable'))).toEqual(ALL_UNAVAILABLE);
  });

  // The carrier's 4px clip margin counts as scrollable overflow while a tab
  // leaves. Flush against the card's bottom it flashed a scrollbar on every
  // switch, so the bottom padding has to sit outside it, on the panel.
  it('keeps the bottom padding outside the height carrier', async () => {
    loadPage();
    openModal();
    await panel();

    const tabPanel = screen.getByTestId('eligibility-modal-panel');
    expect(tabPanel.className).toContain('pb-5');
    expect(tabPanel.className).toContain('sm:pb-8');
    const carrier = tabPanel.firstElementChild as HTMLElement;
    expect(carrier.className).toContain('overflow-clip');
    expect(carrier.outerHTML).not.toMatch(/\bpb-/);
  });

  it('closes from the close button and reopens on General', async () => {
    loadPage();
    openModal();
    selectTab('UK');
    await panel();

    fireEvent.click(screen.getByTestId('eligibility-modal-close'));
    await waitFor(() => expect(modal()).toBeNull());

    openModal();
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');
  });

  it('closes on Escape', async () => {
    loadPage();
    openModal();

    fireEvent.keyDown(modal()!, { key: 'Escape' });
    await waitFor(() => expect(modal()).toBeNull());
  });

  describe('beside other modals', () => {
    it('steps aside when another modal opens over it, and does not come back unasked', async () => {
      const { update } = loadPage();
      openModal();
      expect(modal()).not.toBeNull();

      update({ other: true });
      await waitFor(() => expect(modal()).toBeNull());

      update({ other: false });
      expect(modal()).toBeNull();
    });

    it('does not open over the app loader, the connect modal or a transaction', () => {
      vi.useFakeTimers();
      const { update } = loadPage({ loaderCovering: true });
      openModal();
      expect(modal()).toBeNull();

      // A request kept waiting lapses rather than opening later.
      act(() => vi.advanceTimersByTime(1000));
      update();
      expect(modal()).toBeNull();

      h.connectModalOpen = true;
      update();
      openModal();
      expect(modal()).toBeNull();
      act(() => vi.advanceTimersByTime(1000));

      h.connectModalOpen = false;
      h.transactionModalOpen = true;
      update();
      openModal();
      expect(modal()).toBeNull();
    });

    it('keeps the limited access modal waiting, which then takes its turn', () => {
      vi.useFakeTimers();
      loadPage({ restricted: true });
      // Asked for before the limited access modal's hold runs out.
      openModal();
      act(() => vi.advanceTimersByTime(1000));
      expect(modal()).not.toBeNull();
      expect(limitedAccessModal()).toBeNull();

      fireEvent.click(screen.getByTestId('eligibility-modal-close'));
      act(() => vi.advanceTimersByTime(1000));
      expect(limitedAccessModal()).not.toBeNull();
      expect(screen.getByRole('button', { name: 'I confirm' })).toBeTruthy();
    });
  });
});
