import { describe, expect, it } from 'vitest';
import { centsToInput, creditsToCents, formatCredits, parseCredits, payoutFor } from './money';

describe('parseCredits', () => {
  it('parses whole and fractional credits without float error', () => {
    expect(parseCredits('10')).toBe(1000);
    expect(parseCredits('12.5')).toBe(1250);
    expect(parseCredits('0.07')).toBe(7);
    expect(parseCredits('19.99')).toBe(1999);
  });

  it('rejects malformed input', () => {
    for (const bad of ['', 'abc', '-5', '1.234', '1e5', '1,000']) {
      expect(parseCredits(bad)).toBeNull();
    }
  });
});

describe('payoutFor', () => {
  it('multiplies exactly and rounds down to a whole cent', () => {
    expect(payoutFor(1000, 2.5)).toBe(2500);
    expect(payoutFor(333, 1.01)).toBe(336);
    // 1.15 * 100 is 114.99999 in floating point; the result must still be exact.
    expect(payoutFor(10000, 1.15)).toBe(11500);
  });
});

describe('formatting', () => {
  it('formats cents for display and input', () => {
    expect(formatCredits(123456)).toBe('1,234.56');
    expect(formatCredits(5)).toBe('0.05');
    expect(centsToInput(1000)).toBe('10');
    expect(centsToInput(1205)).toBe('12.05');
    expect(creditsToCents(19.99)).toBe(1999);
  });
});
