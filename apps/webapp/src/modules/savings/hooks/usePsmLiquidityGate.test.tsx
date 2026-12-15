import { renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Pool = { value: bigint; decimals: number } | undefined;

const usds = (n: number): Pool => ({ value: BigInt(n) * 10n ** 18n, decimals: 18 });
const usdc = (n: number): Pool => ({ value: BigInt(n) * 10n ** 6n, decimals: 6 });

const h = vi.hoisted(() => ({
  liquidity: {} as { usds: Pool; usdc: Pool; susds: Pool }
}));

// The PSM3 pocket balances the gate compares against. Stubbed so each pool can
// be drained independently.
vi.mock('@/hooks', () => ({
  usePsmLiquidity: () => ({ data: h.liquidity })
}));

import { usePsmLiquidityGate, type PsmLiquidityToken } from './usePsmLiquidityGate';

const gate = (output: PsmLiquidityToken, required: bigint, enabled = true) =>
  renderHook(() => usePsmLiquidityGate({ enabled, output, required })).result.current;

const WAD = 10n ** 18n;
const USDC_UNIT = 10n ** 6n;

describe('usePsmLiquidityGate', () => {
  beforeEach(() => {
    // Optimism on 2026-11-18 (APP-709): USDS all but drained, USDC and sUSDS deep.
    h.liquidity = { usds: usds(7), usdc: usdc(1_000_000), susds: usds(1_390_000) };
  });
  afterEach(() => cleanup());

  describe('withdraw to USDS', () => {
    it('allows an amount within the PSM3 USDS balance', () => {
      expect(gate('USDS', 7n * WAD)).toEqual({ ready: true });
    });

    it('blocks an amount above it and points to USDC when USDC covers it', () => {
      expect(gate('USDS', 68_211n * WAD)).toEqual({
        ready: true,
        block: { symbol: 'USDS', available: 7n * WAD, decimals: 18, alternative: 'USDC' }
      });
    });

    it('offers no alternative when USDC is short too', () => {
      expect(gate('USDS', 2_000_000n * WAD).block).toEqual({
        symbol: 'USDS',
        available: 7n * WAD,
        decimals: 18,
        alternative: undefined
      });
    });
  });

  describe('withdraw to USDC', () => {
    beforeEach(() => {
      h.liquidity = { usds: usds(50_000), usdc: usdc(100), susds: usds(1_390_000) };
    });

    it('allows an amount within the PSM3 USDC balance, in 6-decimal units', () => {
      expect(gate('USDC', 100n * USDC_UNIT)).toEqual({ ready: true });
    });

    it('blocks an amount above it and points to USDS when USDS covers it', () => {
      expect(gate('USDC', 100n * USDC_UNIT + 1n)).toEqual({
        ready: true,
        block: { symbol: 'USDC', available: 100n * USDC_UNIT, decimals: 6, alternative: 'USDS' }
      });
    });

    it('offers no alternative when USDS is short too', () => {
      expect(gate('USDC', 60_000n * USDC_UNIT).block?.alternative).toBeUndefined();
    });
  });

  describe('supply (pays out sUSDS)', () => {
    it('allows a min-out within the PSM3 sUSDS balance', () => {
      expect(gate('sUSDS', 1_000n * WAD)).toEqual({ ready: true });
    });

    it('blocks a min-out above it, with no alternative', () => {
      expect(gate('sUSDS', 1_400_000n * WAD)).toEqual({
        ready: true,
        block: { symbol: 'sUSDS', available: 1_390_000n * WAD, decimals: 18, alternative: undefined }
      });
    });
  });

  it('holds until the output token balance has answered', () => {
    h.liquidity = { usds: undefined, usdc: usdc(1_000_000), susds: usds(1_390_000) };
    expect(gate('USDS', 1n)).toEqual({ ready: false });
  });

  it('does not offer an alternative whose balance has not answered', () => {
    h.liquidity = { usds: usds(7), usdc: undefined, susds: usds(1_390_000) };
    expect(gate('USDS', 100n * WAD).block?.alternative).toBeUndefined();
  });

  it('stays open on mainnet, where there is no PSM3', () => {
    h.liquidity = { usds: undefined, usdc: undefined, susds: undefined };
    expect(gate('USDS', 1_000_000n * WAD, false)).toEqual({ ready: true });
  });

  it('never blocks a zero amount, even against an empty pool', () => {
    h.liquidity = { usds: usds(0), usdc: usdc(0), susds: usds(0) };
    expect(gate('USDS', 0n)).toEqual({ ready: true });
  });
});
