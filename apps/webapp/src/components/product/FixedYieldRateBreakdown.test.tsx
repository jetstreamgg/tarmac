import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { PendleRateBreakdown } from '@/hooks';
import { FixedYieldRateBreakdown } from './FixedYieldRateBreakdown';

i18n.load('en', {});
i18n.activate('en');

vi.mock('@/modules/ui/components/TokenIcon', () => ({ TokenIcon: () => null }));

const boosted: PendleRateBreakdown = {
  netRate: 0.051,
  fixedApy: 0.036,
  boostApr: 0.015,
  rewardSymbol: 'USDS'
};

const renderRate = (breakdown: PendleRateBreakdown | undefined, value: string) =>
  render(
    <I18nProvider i18n={i18n}>
      <TooltipProvider delayDuration={0}>
        <FixedYieldRateBreakdown breakdown={breakdown} value={value} />
      </TooltipProvider>
    </I18nProvider>
  );

// Radix opens a tooltip on a mouse pointer moving over the trigger, after
// the trigger's own provider delay (300ms) — a timer, hence the flush.
const hoverTrigger = async () => {
  const trigger = screen.getByTestId('fixed-yield-rate-breakdown');
  fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 350));
  });
  return trigger;
};

/**
 * The Fixed Yield rate while a boost campaign runs (APP-717): the net figure
 * with the stars mark, hoverable for the fixed rate and the boost. With no
 * active boost it is the bare fixed rate, as before the campaign.
 */
describe('FixedYieldRateBreakdown', () => {
  afterEach(cleanup);

  it('shows the bare figure — no mark, no tooltip — without an active boost', () => {
    renderRate(undefined, '3.60%');

    expect(screen.queryByTestId('fixed-yield-rate-breakdown')).toBeNull();
    const figure = screen.getByText('3.60%');
    expect(figure.className).toContain('inline-flex');
    expect(figure.querySelector('svg')).toBeNull();
  });

  it('marks the net figure and breaks it down into the fixed rate and the boost', async () => {
    renderRate(boosted, '5.10%');
    const trigger = await hoverTrigger();

    expect(trigger.className).toContain('inline-flex');
    expect(trigger.textContent).toBe('5.10%');
    expect(trigger.querySelector('svg')).not.toBeNull();

    expect(screen.getAllByText('Net Rate').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Fixed Rate').length).toBeGreaterThan(0);
    expect(screen.getAllByText('3.60%').length).toBeGreaterThan(0);
    expect(screen.getAllByText('USDS Boost').length).toBeGreaterThan(0);
    expect(screen.getAllByText('+1.50%').length).toBeGreaterThan(0);
  });
});
