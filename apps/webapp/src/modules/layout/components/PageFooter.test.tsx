import { describe, expect, it, vi, beforeEach } from 'vitest';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { fireEvent, render as rtlRender, renderHook, screen } from '@testing-library/react';
import { clearEligibilityInfoRequest, useEligibilityInfoRequested } from '@/hooks/ui/useEligibilityInfo';
import { PageFooter } from './PageFooter';

i18n.load('en', {});
i18n.activate('en');

const render = () =>
  rtlRender(
    <I18nProvider i18n={i18n}>
      <PageFooter />
    </I18nProvider>
  );

const mocks = vi.hoisted(() => ({ footerLinks: [] as { url: string; name: string; highlight?: string }[] }));

vi.mock('@/lib/utils', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/utils')>();
  return { ...actual, getFooterLinks: () => mocks.footerLinks };
});

beforeEach(() => {
  clearEligibilityInfoRequest();
  mocks.footerLinks = [
    { url: 'https://docs.sky.money/legal-terms', name: 'Terms of Use' },
    { url: 'https://docs.sky.money/user-risks', name: 'User Risk Documentation' }
  ];
});

describe('PageFooter', () => {
  it('renders the copyright line for the current year', () => {
    render();

    expect(screen.getByText(`© ${new Date().getFullYear()} All rights reserved`)).toBeTruthy();
  });

  // The shell column is min-h-svh, so without this a page shorter than the
  // viewport leaves the footer stranded mid-screen with dead space under it.
  it('takes the leftover column space so it rides the bottom of short pages', () => {
    render();

    expect(screen.getByTestId('page-footer').className).toContain('mt-auto');
  });

  // The footer is the landing page's bottom row only — the legal disclaimer
  // that used to sit above it was cut.
  it('renders no disclaimer copy', () => {
    render();

    expect(screen.queryByTestId('page-footer-disclaimer')).toBeNull();
    expect(screen.queryByText(/IMPORTANT DISCLAIMER/)).toBeNull();
    expect(screen.getByTestId('page-footer').querySelectorAll('p')).toHaveLength(1);
  });

  it('renders the configured legal links, opening them in a new tab', () => {
    render();

    const terms = screen.getByRole('link', { name: 'Terms of Use' });
    expect(terms.getAttribute('href')).toBe('https://docs.sky.money/legal-terms');
    expect(terms.getAttribute('target')).toBe('_blank');
    expect(screen.getByRole('link', { name: 'User Risk Documentation' })).toBeTruthy();
  });

  // The footer carries the legal documents only; the deployment's non-legal
  // entries stay in the More menu.
  it('drops non-legal links such as Bug Bounty', () => {
    mocks.footerLinks = [
      { url: 'https://docs.sky.money/legal-terms', name: 'Terms of Use' },
      { url: 'https://docs.sky.money/legal-terms#privacy-policy', name: 'Privacy Policy' },
      { url: 'https://docs.sky.money/user-risks', name: 'User Risk Documentation' },
      { url: 'https://immunefi.com/bug-bounty/sky/information/', name: 'Bug Bounty' }
    ];

    render();

    expect(screen.getAllByRole('link').map(a => a.textContent)).toEqual([
      'Terms of Use',
      'Privacy Policy',
      'User Risk Documentation'
    ]);
  });

  it('drops links that fail the allow-list sanitizer', () => {
    // Legal by name, so only the sanitizer can reject it.
    mocks.footerLinks = [
      { url: 'https://docs.sky.money/legal-terms', name: 'Terms of Use' },
      { url: 'http://evil.example.com', name: 'Privacy Policy' }
    ];

    render();

    expect(screen.queryByRole('link', { name: 'Privacy Policy' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Terms of Use' })).toBeTruthy();
  });

  it('still renders the copyright when no links are configured', () => {
    mocks.footerLinks = [];

    render();

    expect(screen.getByTestId('page-footer')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('ends with "Eligibility", which asks for the eligibility modal', () => {
    const { result } = renderHook(() => useEligibilityInfoRequested());
    render();

    const nav = screen.getByRole('navigation');
    const eligibility = screen.getByRole('button', { name: 'Eligibility' });
    expect(nav.lastElementChild).toBe(eligibility);
    expect(result.current).toBe(false);

    fireEvent.click(eligibility);
    expect(result.current).toBe(true);
  });

  it('keeps "Eligibility" when no links are configured', () => {
    mocks.footerLinks = [];

    render();

    expect(screen.getByRole('button', { name: 'Eligibility' })).toBeTruthy();
  });
});
