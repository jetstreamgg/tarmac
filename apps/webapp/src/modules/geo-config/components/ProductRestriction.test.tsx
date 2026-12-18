import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ countryCode: 'US' }));
vi.mock('../hooks/useGeoConfig', () => ({
  useGeoConfig: () => ({
    config: { countryCode: h.countryCode },
    isRegionVerified: h.countryCode !== 'XX'
  })
}));

import { AvailabilityStat, FixedYieldWithdrawOnlyNote, WithdrawOnlyNote } from './ProductRestriction';

i18n.load('en', {});
i18n.activate('en');

const UNVERIFIED = "We couldn't verify your region, so Earn products are unavailable.";

// The drawer's note is covered in WalletDrawerAssets.test.tsx.
const CASES: [string, ReactNode, string, { verified: string; unverified: string }][] = [
  [
    'position card note',
    <WithdrawOnlyNote key="note" />,
    'withdraw-only-note',
    {
      verified:
        "Supplying isn't available in your jurisdiction (identified as US). You can still withdraw your assets. Learn more",
      unverified: `${UNVERIFIED} You can still withdraw your assets. Learn more`
    }
  ],
  [
    'Fixed Yield position card note',
    <FixedYieldWithdrawOnlyNote key="fixed" />,
    'withdraw-only-note',
    {
      verified:
        "Supplying isn't available in your jurisdiction (identified as US). You can withdraw now at the current position value or claim the full amount at maturity. Learn more",
      unverified: `${UNVERIFIED} You can withdraw now at the current position value or claim the full amount at maturity. Learn more`
    }
  ],
  [
    'Availability stat',
    <AvailabilityStat key="stat" />,
    'product-availability',
    {
      verified: 'Not available in your jurisdiction (identified as US)',
      unverified: "Unavailable: we couldn't verify your region"
    }
  ]
];

describe('restriction copy by region lookup', () => {
  afterEach(cleanup);

  it.each(CASES)('%s', (_name, element, testId, { verified, unverified }) => {
    for (const [countryCode, copy] of [
      ['US', verified],
      ['XX', unverified]
    ]) {
      h.countryCode = countryCode;
      render(<I18nProvider i18n={i18n}>{element}</I18nProvider>);
      expect(screen.getByTestId(testId).textContent).toBe(copy);
      cleanup();
    }
  });
});
