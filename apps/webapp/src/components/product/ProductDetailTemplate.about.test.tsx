import { cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@lingui/react';
import { i18n } from '@lingui/core';
import { clearEligibilityInfoRequest, useEligibilityInfoRequested } from '@/hooks/ui/useEligibilityInfo';
import { ProductDetailTemplate } from './ProductDetailTemplate';

i18n.load('en', {});
i18n.activate('en');

vi.mock('@/lib/navigation', () => ({
  AppLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a>
}));

vi.mock('@/modules/ui/components/NetworkSelect', () => ({
  NetworkSelect: () => null,
  useNetworkTitleBadge: () => null
}));

const renderAbout = (learnMoreHref?: string) =>
  render(
    <I18nProvider i18n={i18n}>
      <ProductDetailTemplate
        backHref="/earn"
        token={{ icon: <span /> }}
        title="Sky Savings"
        chart={<div />}
        position={<div />}
        details={[]}
        about={{ body: <p>About copy</p>, learnMoreHref }}
        transactions={<div />}
      />
    </I18nProvider>
  );

afterEach(() => {
  clearEligibilityInfoRequest();
  cleanup();
});

describe('ProductDetailTemplate About actions', () => {
  it('links "User Risks" to the product\'s risk documentation, in a new tab', () => {
    renderAbout('https://docs.sky.money/user-risks#vaults');

    const risks = within(screen.getByTestId('product-detail-about')).getByRole('link', {
      name: 'User Risks'
    });
    expect(risks.getAttribute('href')).toBe('https://docs.sky.money/user-risks#vaults');
    expect(risks.getAttribute('target')).toBe('_blank');
    expect(screen.queryByText(/Learn more in the User Risk Documentation/)).toBeNull();
  });

  it('asks for the eligibility modal from "Eligibility"', () => {
    const { result } = renderHook(() => useEligibilityInfoRequested());
    renderAbout('https://docs.sky.money/user-risks');
    expect(result.current).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Eligibility' }));
    expect(result.current).toBe(true);
  });

  it('has no "Statistics" action, and a column left for one', () => {
    renderAbout('https://docs.sky.money/user-risks');

    const actions = screen.getByTestId('product-detail-about-actions');
    expect(actions.children).toHaveLength(2);
    expect(actions.className).toContain('sm:grid-cols-3');
    expect(screen.queryByText('Statistics')).toBeNull();
  });

  it('draws no actions without a risk documentation link', () => {
    renderAbout();

    expect(screen.queryByTestId('product-detail-about-actions')).toBeNull();
  });
});
