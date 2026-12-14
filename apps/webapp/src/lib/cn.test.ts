import { describe, expect, it } from 'vitest';
import { cn } from './cn';

describe('cn', () => {
  it('lets a later font size drop an earlier line height', () => {
    expect(cn('leading-normal font-normal text-base', 'text-sm')).toBe('font-normal text-sm');
    expect(cn('leading-normal text-base')).toBe('text-base');
    expect(cn('leading-none text-[13px]')).toBe('text-[13px]');
  });

  it('keeps a line height that comes after the font size', () => {
    expect(cn('text-xl leading-normal')).toBe('text-xl leading-normal');
    expect(cn('text-base', 'leading-tight')).toBe('text-base leading-tight');
  });
});
