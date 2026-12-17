import { describe, expect, it } from 'vitest';
import { anyPosition } from './anyPosition';

describe('anyPosition', () => {
  it('is true once one balance is held, whatever the others say', () => {
    expect(anyPosition([false, undefined, true])).toBe(true);
  });

  it('stays unknown while any balance is, instead of reporting none', () => {
    expect(anyPosition([false, undefined])).toBeUndefined();
  });

  it('is false only when every balance is read and empty', () => {
    expect(anyPosition([false, false])).toBe(false);
  });
});
