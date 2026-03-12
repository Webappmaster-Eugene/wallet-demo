import {
  normalizeCurrency,
  isUniqueViolation,
  numberToDecimal,
  decimalToNumber,
  decimalEquals,
  decimalGte,
  formatAmount,
} from '../helpers';

describe('helpers', () => {
  describe('normalizeCurrency', () => {
    it('should uppercase currency codes', () => {
      expect(normalizeCurrency('rub')).toBe('RUB');
      expect(normalizeCurrency('Btc')).toBe('BTC');
      expect(normalizeCurrency('USD')).toBe('USD');
    });
  });

  describe('isUniqueViolation', () => {
    it('should detect PostgreSQL unique violation (23505)', () => {
      const err = Object.assign(new Error('duplicate key'), { code: '23505' });
      expect(isUniqueViolation(err)).toBe(true);
    });

    it('should return false for other errors', () => {
      expect(isUniqueViolation(new Error('generic'))).toBe(false);
      expect(isUniqueViolation(null)).toBe(false);
      expect(isUniqueViolation('string')).toBe(false);
    });
  });

  describe('numberToDecimal', () => {
    it('should convert integers', () => {
      expect(numberToDecimal(100)).toBe('100.0000000000');
    });

    it('should convert decimals', () => {
      expect(numberToDecimal(100.5)).toBe('100.5000000000');
    });

    it('should handle very small amounts (crypto)', () => {
      expect(numberToDecimal(0.00000001)).toBe('0.0000000100');
    });

    it('should avoid scientific notation', () => {
      const result = numberToDecimal(0.00000001);
      expect(result).not.toContain('e');
    });
  });

  describe('decimalToNumber', () => {
    it('should parse decimal strings', () => {
      expect(decimalToNumber('100.5000000000')).toBe(100.5);
      expect(decimalToNumber('0')).toBe(0);
    });
  });

  describe('decimalEquals', () => {
    it('should detect equal amounts with different trailing zeros', () => {
      expect(decimalEquals('100.0000000000', '100.0000000000')).toBe(true);
      expect(decimalEquals('100.5', '100.5000000000')).toBe(true);
    });

    it('should detect unequal amounts', () => {
      expect(decimalEquals('100.0000000000', '200.0000000000')).toBe(false);
    });
  });

  describe('decimalGte', () => {
    it('should return true when a >= b', () => {
      expect(decimalGte('100', '50')).toBe(true);
      expect(decimalGte('100', '100')).toBe(true);
    });

    it('should return false when a < b', () => {
      expect(decimalGte('50', '100')).toBe(false);
    });
  });

  describe('formatAmount', () => {
    it('should format integer amounts', () => {
      expect(formatAmount('10000.0000000000')).toBe('10000.00');
    });

    it('should preserve meaningful decimals', () => {
      expect(formatAmount('100.5000000000')).toBe('100.5');
    });

    it('should preserve crypto precision', () => {
      expect(formatAmount('0.0050000000')).toBe('0.005');
    });
  });
});
