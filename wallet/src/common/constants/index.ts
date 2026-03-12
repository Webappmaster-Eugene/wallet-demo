/** Default daily charge limit per user per currency (in major units) */
export const DEFAULT_DAILY_CHARGE_LIMIT = '10000';

/** Default application port */
export const DEFAULT_PORT = 3000;

/** Maximum number of transactions returned in balance query */
export const MAX_TRANSACTIONS_LIMIT = 1000;

/** Maximum decimal places for crypto amounts */
export const MAX_AMOUNT_DECIMAL_PLACES = 10;

/** Precision and scale for numeric(20,10) in PostgreSQL */
export const AMOUNT_PRECISION = 20;
export const AMOUNT_SCALE = 10;

/**
 * Maximum allowed amount per single transaction.
 * Prevents accidental or malicious transfers of absurd sums.
 * numeric(20,10) allows up to 9,999,999,999.9999999999 — we cap well below that.
 */
export const MAX_TRANSACTION_AMOUNT = 1_000_000_000; // 1 billion

/**
 * Rate limiting: requests per TTL window per IP.
 * Protects against brute-force and automated abuse.
 */
export const THROTTLE_TTL_SECONDS = 60;
export const THROTTLE_LIMIT = 100;

/** Maximum request body size in bytes (1 MB) */
export const MAX_REQUEST_BODY_SIZE = '1mb';
