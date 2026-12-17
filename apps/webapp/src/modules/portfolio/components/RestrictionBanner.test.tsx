import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RESTRICTION_LEARN_MORE_URL } from '@/modules/geo-config/constants';
import { RestrictionBanner } from './RestrictionBanner';

i18n.load('en', {});
i18n.activate('en');

const h = vi.hoisted(() => ({ geo: { config: { countryCode: 'US' }, isRegionVerified: true } }));
vi.mock('@/modules/geo-config/hooks/useGeoConfig', () => ({ useGeoConfig: () => h.geo }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>
}));

const renderBanner = (
  state: 'withdraw-only' | 'withdraw-only-unlisted' | 'view-only',
  { hasEndedFarm = false } = {}
) =>
  render(
    <I18nProvider i18n={i18n}>
      <RestrictionBanner state={state} hasEndedFarm={hasEndedFarm} />
    </I18nProvider>
  );

describe('RestrictionBanner', () => {
  afterEach(() => {
    h.geo = { config: { countryCode: 'US' }, isRegionVerified: true };
    cleanup();
  });

  it('tells a holder they can withdraw, naming the region', () => {
    renderBanner('withdraw-only');
    const banner = screen.getByTestId('portfolio-withdraw-only-banner');
    expect(banner.textContent).toContain('Your Earn positions are withdraw only');
    expect(banner.textContent).toContain('your jurisdiction (identified as US)');
    expect(screen.getByRole('link', { name: 'Learn more' }).getAttribute('href')).toBe(
      RESTRICTION_LEARN_MORE_URL
    );
  });

  it('mentions no ended farm when every position has a card', () => {
    renderBanner('withdraw-only');
    const text = screen.getByTestId('portfolio-withdraw-only-banner').querySelector('p')?.textContent;
    expect(text).toMatch(/listed below, and you can withdraw from each of them\.$/);
    expect(screen.queryByRole('link', { name: 'Earn page' })).toBeNull();
  });

  it('adds the Earn page for an ended farm held beside listed positions', () => {
    renderBanner('withdraw-only', { hasEndedFarm: true });
    const text = screen.getByTestId('portfolio-withdraw-only-banner').querySelector('p')?.textContent;
    expect(text).toMatch(/each of them\. Withdraw from ended rewards on the Earn page\.$/);
    expect(screen.getByRole('link', { name: 'Earn page' }).getAttribute('href')).toBe('/earn');
  });

  it('points to the Earn page when the position has no card on Portfolio', () => {
    renderBanner('withdraw-only-unlisted', { hasEndedFarm: true });
    const banner = screen.getByTestId('portfolio-withdraw-only-banner');
    expect(banner.textContent).toContain('Your Earn positions are withdraw only');
    expect(banner.textContent).not.toMatch(/listed below|ended rewards/);
    expect(screen.getByRole('link', { name: 'Earn page' }).getAttribute('href')).toBe('/earn');
  });

  it('tells a wallet with no position it is view only', () => {
    renderBanner('view-only');
    expect(screen.getByTestId('portfolio-view-only-banner').textContent).toContain(
      'Earn products are view only'
    );
  });

  it.each([
    [
      'withdraw-only',
      'Your existing positions are listed below, and you can withdraw from each of them. Withdraw from ended rewards on the Earn page.'
    ],
    ['withdraw-only-unlisted', 'You can still withdraw your existing positions from the Earn page.'],
    ['view-only', 'You can still view your stablecoin balances and explore products.']
  ] as const)('says the region could not be verified (%s)', (state, whatIsLeft) => {
    h.geo = { config: { countryCode: 'XX' }, isRegionVerified: false };
    renderBanner(state, { hasEndedFarm: true });
    const banner = screen.getByTestId(/portfolio-(withdraw|view)-only-banner/);
    expect(banner.querySelector('p')?.textContent).toBe(
      `We couldn't verify your region, so Earn products are unavailable. ${whatIsLeft}`
    );
    expect(banner.textContent).not.toMatch(/jurisdiction|XX/);
  });
});
