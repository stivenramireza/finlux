import { describe, expect, it } from 'vitest';
import {
  amountNumberToDecimalString,
  fromMinorUnits,
  subtractDecimalStrings,
  sumDecimalStrings,
  toMinorUnits,
} from './decimal.js';

describe('decimal helpers (v2, scale 2)', () => {
  describe('amountNumberToDecimalString', () => {
    it('normalizes a Data-API number to a 2-decimal string', () => {
      expect(amountNumberToDecimalString(20)).toBe('20.00');
      expect(amountNumberToDecimalString(20.5)).toBe('20.50');
      expect(amountNumberToDecimalString(19154667)).toBe('19154667.00');
      expect(amountNumberToDecimalString(0.01)).toBe('0.01');
    });

    it('throws on a non-finite number', () => {
      expect(() => amountNumberToDecimalString(Number.NaN)).toThrow();
      expect(() =>
        amountNumberToDecimalString(Number.POSITIVE_INFINITY),
      ).toThrow();
    });

    it('throws when the number has more than 2 decimals of precision', () => {
      expect(() => amountNumberToDecimalString(1.005)).toThrow();
    });
  });

  describe('minor-unit round trip', () => {
    it('round-trips through BigInt minor units', () => {
      expect(fromMinorUnits(toMinorUnits('20.00'))).toBe('20.00');
      expect(fromMinorUnits(toMinorUnits('0.01'))).toBe('0.01');
      expect(fromMinorUnits(toMinorUnits('-20.00'))).toBe('-20.00');
    });
  });

  describe('sumDecimalStrings', () => {
    it('sums exactly without float drift', () => {
      // 0.1 + 0.2 is the classic float trap; here it must be exact.
      expect(sumDecimalStrings(['0.10', '0.20'])).toBe('0.30');
      expect(sumDecimalStrings(['1000000.00', '2000000.50'])).toBe(
        '3000000.50',
      );
      expect(sumDecimalStrings([])).toBe('0.00');
    });
  });

  describe('subtractDecimalStrings', () => {
    it('subtracts and preserves a negative balance', () => {
      expect(subtractDecimalStrings('30.00', '10.00')).toBe('20.00');
      expect(subtractDecimalStrings('10.00', '30.00')).toBe('-20.00');
    });
  });
});
