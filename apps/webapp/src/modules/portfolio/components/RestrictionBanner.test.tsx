import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLimitedAccessInfoRequest,
  useLimitedAccessInfoRequested
} from '@/modules/geo-config/limitedAccessInfo';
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
  { hasEndedFarm = false, hasBlockedWithdraw = false } = {}
) =>
  render(
    <I18nProvider i18n={i18n}>
      <RestrictionBanner state={state} hasEndedFarm={hasEndedFarm} hasBlockedWithdraw={hasBlockedWithdraw} />
    </I18nProvider>
  );

const requested = () => renderHook(() => useLimitedAccessInfoRequested()).result.current;

describe('RestrictionBanner', () => {
  afterEach(() => {
    clearLimitedAccessInfoRequest();
    h.geo = { config: { countryCode: 'US' }, isRegionVerified: true };
    cleanup();
  });

  it('tells a holder they can withdraw, naming the region', () => {
    renderBanner('withdraw-only');
    const banner = screen.getByTestId('portfolio-withdraw-only-banner');
    expect(banner.textContent).toContain('Your Earn positions are withdraw only');
    expect(banner.textContent).toContain('your jurisdiction (identified as US)');
  });

  it.each(['withdraw-only', 'withdraw-only-unlisted', 'view-only'] as const)(
    'asks for the limited access modal from Learn more (%s)',
    state => {
      renderBanner(state);
      expect(screen.queryByRole('link', { name: 'Learn more' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Learn more' }));
      expect(requested()).toBe(true);
    }
  );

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

  const VERIFIED =
    "Sky.money Earn products are unavailable in your jurisdiction (identified as US), so you can't add new assets.";
  const UNVERIFIED = "We couldn't verify your region, so Earn products are unavailable.";

  it.each([
    [
      'verified',
      true,
      false,
      `${VERIFIED} Your existing positions are listed below, and you can withdraw from each of them.`
    ],
    ['verified', true, true, `${VERIFIED} Your existing positions are listed below.`],
    [
      'unverified',
      false,
      false,
      `${UNVERIFIED} Your existing positions are listed below, and you can withdraw from each of them.`
    ],
    ['unverified', false, true, `${UNVERIFIED} Your existing positions are listed below.`]
  ])(
    'promises a withdrawal from each position only when none is blocked (%s region, blocked: %s)',
    (_region, isRegionVerified, hasBlockedWithdraw, copy) => {
      h.geo = { config: { countryCode: isRegionVerified ? 'US' : 'XX' }, isRegionVerified };
      renderBanner('withdraw-only', { hasBlockedWithdraw });
      expect(screen.getByTestId('portfolio-withdraw-only-banner').querySelector('p')?.textContent).toBe(copy);
    }
  );

  it('keeps the ended farm sentence after the shorter one', () => {
    renderBanner('withdraw-only', { hasEndedFarm: true, hasBlockedWithdraw: true });
    expect(screen.getByTestId('portfolio-withdraw-only-banner').querySelector('p')?.textContent).toBe(
      `${VERIFIED} Your existing positions are listed below. Withdraw from ended rewards on the Earn page.`
    );
  });

  it('leaves the other states alone when a withdrawal is blocked', () => {
    renderBanner('withdraw-only-unlisted', { hasBlockedWithdraw: true });
    expect(screen.getByTestId('portfolio-withdraw-only-banner').querySelector('p')?.textContent).toBe(
      `${VERIFIED} You can still withdraw your existing positions from the Earn page.`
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
