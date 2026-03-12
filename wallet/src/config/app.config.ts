import { DEFAULT_DAILY_CHARGE_LIMIT, DEFAULT_PORT } from '../common/constants';

export interface AppConfig {
  port: number;
  /** Daily charge limit per user per currency, as a decimal string (e.g. "10000") */
  dailyChargeLimit: string;
}

export function loadAppConfig(): AppConfig {
  const port = parseInt(process.env.PORT || String(DEFAULT_PORT), 10);
  if (isNaN(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }

  const dailyChargeLimit =
    process.env.DAILY_CHARGE_LIMIT || DEFAULT_DAILY_CHARGE_LIMIT;

  // Validate that the limit is a valid positive number
  const limitNum = parseFloat(dailyChargeLimit);
  if (isNaN(limitNum) || limitNum <= 0) {
    throw new Error(`Invalid DAILY_CHARGE_LIMIT: ${dailyChargeLimit}`);
  }

  return { port, dailyChargeLimit };
}
