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

const renderBanner = (state: 'withdraw-only' | 'withdraw-only-unlisted' | 'view-only') =>
  render(
    <I18nProvider i18n={i18n}>
      <RestrictionBanner state={state} />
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
    expect(banner.textContent).toContain('Your positions are now withdraw only');
    expect(banner.textContent).toContain('your jurisdiction (identified as US)');
    expect(screen.getByRole('link', { name: 'Learn more' }).getAttribute('href')).toBe(
      RESTRICTION_LEARN_MORE_URL
    );
  });

  it('points to the Earn page when the position has no card on Portfolio', () => {
    renderBanner('withdraw-only-unlisted');
    const banner = screen.getByTestId('portfolio-withdraw-only-banner');
    expect(banner.textContent).toContain('Your positions are now withdraw only');
    expect(banner.textContent).not.toContain('listed below');
    expect(screen.getByRole('link', { name: 'Earn page' }).getAttribute('href')).toBe('/earn');
  });

  it('tells a wallet with no position it is view only', () => {
    renderBanner('view-only');
    expect(screen.getByTestId('portfolio-view-only-banner').textContent).toContain(
      'Your wallet is view only'
    );
  });

  it('names no country when the region is unverified', () => {
    h.geo = { config: { countryCode: 'XX' }, isRegionVerified: false };
    renderBanner('view-only');
    expect(screen.getByTestId('portfolio-view-only-banner').textContent).not.toMatch(/identified|XX/);
  });
});
