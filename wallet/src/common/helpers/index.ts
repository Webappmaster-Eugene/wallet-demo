import { AMOUNT_SCALE } from '../constants';

/**
 * Normalize currency code to uppercase for consistent storage.
 * Prevents duplicate wallets for "rub" vs "RUB".
 */
export function normalizeCurrency(currency: string): string {
  return currency.toUpperCase();
}

/**
 * Check if an error is a PostgreSQL unique violation (code 23505).
 * Used for idempotency race condition handling.
 */
export function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as Record<string, unknown>).code === '23505'
  );
}

/**
 * Convert a number to a fixed-precision decimal string suitable for
 * numeric(20,10) storage. Uses toFixed to avoid scientific notation
 * for very small crypto amounts (e.g., 0.00000001).
 */
export function numberToDecimal(amount: number): string {
  return amount.toFixed(AMOUNT_SCALE);
}

/**
 * Convert a numeric string from the database to a JS number for API responses.
 * Safe for values within Number.MAX_SAFE_INTEGER range.
 */
export function decimalToNumber(value: string): number {
  return parseFloat(value);
}

/**
 * Compare two decimal amounts for equality.
 * Normalizes both to fixed-precision strings to avoid floating-point mismatch.
 */
export function decimalEquals(a: string, b: string): boolean {
  return parseFloat(a).toFixed(AMOUNT_SCALE) === parseFloat(b).toFixed(AMOUNT_SCALE);
}

/**
 * Check if decimal a >= decimal b.
 * Used for balance sufficiency checks.
 */
export function decimalGte(a: string, b: string): boolean {
  return parseFloat(a) >= parseFloat(b);
}

/**
 * Format a decimal string for display in error messages.
 * Removes unnecessary trailing zeros.
 */
export function formatAmount(value: string): string {
  const num = parseFloat(value);
  // Use enough decimal places but trim trailing zeros
  const fixed = num.toFixed(AMOUNT_SCALE);
  // Remove trailing zeros after decimal point, keep at least 2 decimals
  const trimmed = fixed.replace(/(\.\d*[1-9])0+$/, '$1').replace(/\.0{10}$/, '.00');
  return trimmed;
}
