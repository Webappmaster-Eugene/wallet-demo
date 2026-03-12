import { Injectable, Logger } from '@nestjs/common';
import { WalletRepository } from './wallet.repository';
import { Transaction } from '../database/schema';
import { AppConfig, loadAppConfig } from '../config/app.config';
import { TransactionType } from '../common/enums';
import { TransactionResponse, BalanceResponse, TransactionInsert } from '../common/types';
import {
  normalizeCurrency,
  isUniqueViolation,
  numberToDecimal,
  decimalToNumber,
  decimalEquals,
  decimalGte,
} from '../common/helpers';
import {
  InsufficientFundsError,
  LimitExceededError,
  WalletNotFoundError,
  IdempotencyKeyConflictError,
  UserNotFoundError,
} from '../common/errors/wallet.errors';

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);
  private readonly config: AppConfig;

  constructor(private readonly repository: WalletRepository) {
    this.config = loadAppConfig();
  }

  /**
   * Top up a user's wallet. Auto-creates the wallet if it doesn't exist.
   * Uses pessimistic locking (SELECT FOR UPDATE) to prevent race conditions.
   * Idempotency is enforced via UNIQUE constraint on idempotency_key.
   */
  async topup(
    userId: string,
    amount: number,
    currency: string,
    idempotencyKey: string,
  ): Promise<TransactionResponse> {
    const amountStr = numberToDecimal(amount);
    currency = normalizeCurrency(currency);

    try {
      return await this.repository.withinTransaction(async (tx) => {
        // 1. Idempotency check
        const existing = await this.repository.findTransactionByIdempotencyKey(
          tx,
          idempotencyKey,
        );

        if (existing) {
          this.validateIdempotencyParams(existing, {
            userId,
            amount: amountStr,
            currency,
            type: TransactionType.TOPUP,
            idempotencyKey,
          });

          this.logger.log(
            `Idempotent replay: topup key=${idempotencyKey} user=${userId}`,
          );
          return this.toResponse(existing, true);
        }

        // 2. Verify user exists
        const user = await this.repository.findUserById(tx, userId);
        if (!user) {
          throw new UserNotFoundError(userId);
        }

        // 3. Find or create wallet (auto-create on topup)
        let wallet = await this.repository.findWalletForUpdate(
          tx,
          userId,
          currency,
        );

        if (!wallet) {
          wallet = await this.repository.createWallet(tx, userId, currency);
        }

        // 4. Record balance before
        const balanceBefore = wallet.balance!;

        // 5. Update balance using SQL arithmetic
        const balanceAfter = await this.repository.addToBalance(
          tx,
          wallet.id,
          amountStr,
        );

        // 6. Insert transaction record
        const insertData: TransactionInsert = {
          walletId: wallet.id,
          userId,
          type: TransactionType.TOPUP,
          amount: amountStr,
          currency,
          idempotencyKey,
          balanceBefore,
          balanceAfter,
        };

        const txRecord = await this.repository.insertTransaction(tx, insertData);

        this.logger.log(
          `Topup completed: txId=${txRecord.id} user=${userId} amount=${amount} ${currency}`,
        );

        return this.toResponse(txRecord, false);
      });
    } catch (error) {
      return this.handleUniqueViolationOrRethrow(error, idempotencyKey, {
        userId,
        amount: amountStr,
        currency,
        type: TransactionType.TOPUP,
      });
    }
  }

  /**
   * Charge (deduct) from a user's wallet.
   * Checks: user exists → wallet exists → sufficient balance → daily limit not exceeded.
   * All checks happen inside a single transaction with FOR UPDATE lock.
   */
  async charge(
    userId: string,
    amount: number,
    currency: string,
    idempotencyKey: string,
    reason: string,
  ): Promise<TransactionResponse> {
    const amountStr = numberToDecimal(amount);
    currency = normalizeCurrency(currency);

    try {
      return await this.repository.withinTransaction(async (tx) => {
        // 1. Idempotency check
        const existing = await this.repository.findTransactionByIdempotencyKey(
          tx,
          idempotencyKey,
        );

        if (existing) {
          this.validateIdempotencyParams(existing, {
            userId,
            amount: amountStr,
            currency,
            type: TransactionType.CHARGE,
            idempotencyKey,
            reason,
          });

          this.logger.log(
            `Idempotent replay: charge key=${idempotencyKey} user=${userId}`,
          );
          return this.toResponse(existing, true);
        }

        // 2. Verify user exists
        const user = await this.repository.findUserById(tx, userId);
        if (!user) {
          throw new UserNotFoundError(userId);
        }

        // 3. Find wallet with lock (charge requires existing wallet)
        const wallet = await this.repository.findWalletForUpdate(
          tx,
          userId,
          currency,
        );

        if (!wallet) {
          throw new WalletNotFoundError(userId, currency);
        }

        // 4. Check sufficient balance
        if (!decimalGte(wallet.balance!, amountStr)) {
          throw new InsufficientFundsError(wallet.balance!, amountStr, currency);
        }

        // 5. Check daily charge limit (computed entirely in SQL for precision)
        const { exceeded, currentTotal } =
          await this.repository.isDailyLimitExceeded(
            tx,
            userId,
            currency,
            amountStr,
            this.config.dailyChargeLimit,
          );

        if (exceeded) {
          throw new LimitExceededError(
            currentTotal,
            amountStr,
            this.config.dailyChargeLimit,
            currency,
          );
        }

        // 6. Record balance before
        const balanceBefore = wallet.balance!;

        // 7. Update balance using SQL arithmetic
        const balanceAfter = await this.repository.subtractFromBalance(
          tx,
          wallet.id,
          amountStr,
        );

        // 8. Insert transaction record
        const insertData: TransactionInsert = {
          walletId: wallet.id,
          userId,
          type: TransactionType.CHARGE,
          amount: amountStr,
          currency,
          idempotencyKey,
          reason,
          balanceBefore,
          balanceAfter,
        };

        const txRecord = await this.repository.insertTransaction(tx, insertData);

        this.logger.log(
          `Charge completed: txId=${txRecord.id} user=${userId} amount=${amount} ${currency} reason="${reason}"`,
        );

        return this.toResponse(txRecord, false);
      });
    } catch (error) {
      return this.handleUniqueViolationOrRethrow(error, idempotencyKey, {
        userId,
        amount: amountStr,
        currency,
        type: TransactionType.CHARGE,
      });
    }
  }

  async getBalance(
    userId: string,
    currency?: string,
    limit: number = 0,
  ): Promise<BalanceResponse> {
    if (currency) {
      currency = normalizeCurrency(currency);
    }

    const userWallets = await this.repository.findWallets(userId, currency);

    if (userWallets.length === 0) {
      throw new WalletNotFoundError(userId, currency);
    }

    const recentTxns = await this.repository.getRecentTransactions(
      userId,
      limit,
    );

    return {
      userId,
      wallets: userWallets.map((w) => ({
        currency: w.currency,
        balance: decimalToNumber(w.balance!),
      })),
      transactions: recentTxns.map((t) => ({
        id: t.id,
        type: t.type,
        amount: decimalToNumber(t.amount!),
        currency: t.currency,
        reason: t.reason,
        balanceBefore: decimalToNumber(t.balanceBefore!),
        balanceAfter: decimalToNumber(t.balanceAfter!),
        createdAt: t.createdAt,
      })),
    };
  }

  /**
   * Handle the race condition where two concurrent requests with the same
   * idempotency key both pass the initial SELECT but one fails on INSERT
   * due to UNIQUE constraint. Re-read the winning transaction outside
   * the failed transaction.
   */
  private async handleUniqueViolationOrRethrow(
    error: unknown,
    idempotencyKey: string,
    incoming: {
      userId: string;
      amount: string;
      currency: string;
      type: TransactionType;
    },
  ): Promise<TransactionResponse> {
    if (!isUniqueViolation(error)) {
      throw error;
    }

    this.logger.warn(
      `Idempotency race condition detected for key=${idempotencyKey}, re-reading`,
    );

    const existing =
      await this.repository.findTransactionByIdempotencyKeyNoTx(
        idempotencyKey,
      );

    if (!existing) {
      throw error;
    }

    this.validateIdempotencyParams(existing, {
      ...incoming,
      idempotencyKey,
    });

    return this.toResponse(existing, true);
  }

  /**
   * Validate that an existing transaction's params match the incoming request.
   * If they differ, the same idempotency key was reused with different data.
   */
  private validateIdempotencyParams(
    existing: Transaction,
    incoming: {
      userId: string;
      amount: string;
      currency: string;
      type: TransactionType;
      idempotencyKey: string;
      reason?: string;
    },
  ): void {
    const mismatch =
      existing.userId !== incoming.userId ||
      !decimalEquals(existing.amount!, incoming.amount) ||
      existing.currency !== incoming.currency ||
      existing.type !== incoming.type ||
      (incoming.reason !== undefined && existing.reason !== incoming.reason);

    if (mismatch) {
      throw new IdempotencyKeyConflictError(incoming.idempotencyKey);
    }
  }

  private toResponse(
    tx: Transaction,
    idempotentReplay: boolean,
  ): TransactionResponse {
    return {
      transactionId: tx.id,
      userId: tx.userId,
      type: tx.type as TransactionType,
      amount: decimalToNumber(tx.amount!),
      currency: tx.currency,
      balanceBefore: decimalToNumber(tx.balanceBefore!),
      balanceAfter: decimalToNumber(tx.balanceAfter!),
      idempotencyKey: tx.idempotencyKey,
      reason: tx.reason ?? undefined,
      createdAt: tx.createdAt,
      idempotentReplay,
    };
  }
}
