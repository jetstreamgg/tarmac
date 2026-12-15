import { i18n } from '@lingui/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { StUsdsBlockedReason, StUsdsSelectionReason } from '@/hooks';
import { getProviderMessage } from './providerNotice';

const message = (rateDifferencePercent: number, blocked?: StUsdsBlockedReason, nativeMaxAmount?: bigint) =>
  getProviderMessage(
    StUsdsSelectionReason.CURVE_ONLY_AVAILABLE,
    rateDifferencePercent,
    'withdraw',
    blocked,
    nativeMaxAmount,
    i18n
  );

describe('getProviderMessage, Curve-only with no native blocked reason (APP-509)', () => {
  beforeAll(() => {
    i18n.load('en', {});
    i18n.activate('en');
  });

  it('names the premium instead of calling native unavailable', () => {
    expect(message(-1.25)).toBe(
      'Showing withdrawal via Curve pool, which is currently 1.25% below the protocol price.'
    );
  });

  it('names a better rate', () => {
    expect(message(0.5)).toBe('Routing through Curve for a better rate (+0.50%)');
  });

  it('keeps the unavailable copy when there is no rate to compare', () => {
    expect(message(0)).toBe('Routing through Curve - native withdrawals unavailable');
  });

  it('leaves the blocked-reason copy alone', () => {
    expect(message(-1.25, StUsdsBlockedReason.LIQUIDITY_EXHAUSTED)).toBe(
      'Protocol liquidity is exhausted. Showing withdrawal via Curve pool, which is currently 1.25% below the protocol price.'
    );
  });

  it('names no premium for an amount-blocked native route that failed to quote', () => {
    const max = 500n * 10n ** 18n;
    expect(message(0, StUsdsBlockedReason.AMOUNT_EXCEEDS_LIQUIDITY, max)).toBe(
      'Routing through Curve, as the liquidity is exhausted'
    );
    expect(message(0, StUsdsBlockedReason.AMOUNT_EXCEEDS_SUPPLY_CAPACITY, max)).toBe(
      'Routing through Curve, as the supply capacity is reached'
    );
    expect(message(-1.25, StUsdsBlockedReason.AMOUNT_EXCEEDS_LIQUIDITY, max)).toContain(
      '1.25% below the protocol price. Avoid'
    );
  });
});
