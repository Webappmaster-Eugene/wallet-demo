import { TransactionType } from '../enums';

/** Response returned by POST /topup and POST /charge */
export interface TransactionResponse {
  transactionId: string;
  userId: string;
  type: TransactionType;
  amount: number;
  currency: string;
  balanceBefore: number;
  balanceAfter: number;
  idempotencyKey: string;
  reason?: string;
  createdAt: Date;
  /** True if this response was returned from an idempotent replay */
  idempotentReplay: boolean;
}

/** Response returned by GET /balance */
export interface BalanceResponse {
  userId: string;
  wallets: Array<{
    currency: string;
    balance: number;
  }>;
  transactions: Array<{
    id: string;
    type: string;
    amount: number;
    currency: string;
    reason: string | null;
    balanceBefore: number;
    balanceAfter: number;
    createdAt: Date;
  }>;
}

/** Data required to insert a new transaction record */
export interface TransactionInsert {
  walletId: string;
  userId: string;
  type: TransactionType;
  amount: string;
  currency: string;
  idempotencyKey: string;
  reason?: string;
  balanceBefore: string;
  balanceAfter: string;
}
