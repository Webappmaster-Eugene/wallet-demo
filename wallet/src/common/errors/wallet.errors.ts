import { HttpException, HttpStatus } from '@nestjs/common';
import { formatAmount } from '../helpers';

interface WalletErrorBody {
  error: {
    code: string;
    message: string;
  };
}

function makeBody(code: string, message: string): WalletErrorBody {
  return { error: { code, message } };
}

export class InsufficientFundsError extends HttpException {
  constructor(available: string, requested: string, currency: string) {
    super(
      makeBody(
        'INSUFFICIENT_FUNDS',
        `Insufficient funds. Available: ${formatAmount(available)} ${currency}, requested: ${formatAmount(requested)} ${currency}`,
      ),
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

export class LimitExceededError extends HttpException {
  constructor(
    dailyTotal: string,
    requested: string,
    limit: string,
    currency: string,
  ) {
    super(
      makeBody(
        'LIMIT_EXCEEDED',
        `Daily charge limit exceeded. Today: ${formatAmount(dailyTotal)} ${currency}, requested: ${formatAmount(requested)} ${currency}, limit: ${formatAmount(limit)} ${currency}`,
      ),
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

export class WalletNotFoundError extends HttpException {
  constructor(userId: string, currency?: string) {
    const currencyPart = currency ? ` for currency ${currency}` : '';
    super(
      makeBody(
        'WALLET_NOT_FOUND',
        `Wallet not found for user ${userId}${currencyPart}`,
      ),
      HttpStatus.NOT_FOUND,
    );
  }
}

export class IdempotencyKeyConflictError extends HttpException {
  constructor(idempotencyKey: string) {
    super(
      makeBody(
        'IDEMPOTENCY_KEY_CONFLICT',
        `Idempotency key "${idempotencyKey}" was already used with different parameters`,
      ),
      HttpStatus.CONFLICT,
    );
  }
}

export class UserNotFoundError extends HttpException {
  constructor(userId: string) {
    super(
      makeBody(
        'USER_NOT_FOUND',
        `User ${userId} not found`,
      ),
      HttpStatus.NOT_FOUND,
    );
  }
}
