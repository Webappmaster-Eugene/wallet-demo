import { Inject, Injectable } from '@nestjs/common';
import { eq, and, sql, desc, gte, lt } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../database/database.module';
import { users, wallets, transactions, Wallet, Transaction, User } from '../database/schema';
import { TransactionInsert } from '../common/types';
import { TransactionType } from '../common/enums';

@Injectable()
export class WalletRepository {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  /**
   * Execute a callback within a database transaction.
   * All wallet operations (topup/charge) run inside a single transaction.
   */
  async withinTransaction<T>(fn: (tx: DrizzleDB) => Promise<T>): Promise<T> {
    return this.db.transaction(fn);
  }

  // ─── Users ───────────────────────────────────────────────────────────────

  /** Find a user by ID. */
  async findUserById(tx: DrizzleDB, userId: string): Promise<User | undefined> {
    const rows = await tx
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return rows[0];
  }

  // ─── Idempotency ────────────────────────────────────────────────────────

  /**
   * Find a transaction by idempotency key (within transaction context).
   * Does NOT acquire a lock — used for the initial idempotency check.
   */
  async findTransactionByIdempotencyKey(
    tx: DrizzleDB,
    idempotencyKey: string,
  ): Promise<Transaction | undefined> {
    const rows = await tx
      .select()
      .from(transactions)
      .where(eq(transactions.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0];
  }

  /**
   * Find a transaction by idempotency key outside of a transaction context.
   * Used for race condition recovery when a concurrent INSERT wins.
   */
  async findTransactionByIdempotencyKeyNoTx(
    idempotencyKey: string,
  ): Promise<Transaction | undefined> {
    const rows = await this.db
      .select()
      .from(transactions)
      .where(eq(transactions.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0];
  }

  // ─── Wallets ─────────────────────────────────────────────────────────────

  /**
   * Find and lock a wallet row (SELECT ... FOR UPDATE).
   * This serializes all concurrent operations on the same wallet.
   */
  async findWalletForUpdate(
    tx: DrizzleDB,
    userId: string,
    currency: string,
  ): Promise<Wallet | undefined> {
    const rows = await tx
      .select()
      .from(wallets)
      .where(and(eq(wallets.userId, userId), eq(wallets.currency, currency)))
      .for('update');
    return rows[0];
  }

  /**
   * Create a new wallet with zero balance.
   * Uses ON CONFLICT DO NOTHING to handle concurrent creation attempts.
   * Returns the wallet with a FOR UPDATE lock.
   */
  async createWallet(
    tx: DrizzleDB,
    userId: string,
    currency: string,
  ): Promise<Wallet> {
    await tx
      .insert(wallets)
      .values({ userId, currency, balance: '0' })
      .onConflictDoNothing({
        target: [wallets.userId, wallets.currency],
      });

    const wallet = await this.findWalletForUpdate(tx, userId, currency);
    if (!wallet) {
      throw new Error(
        `Failed to create or find wallet for user=${userId} currency=${currency}`,
      );
    }
    return wallet;
  }

  /**
   * Add amount to wallet balance using SQL arithmetic for precision.
   * Returns the updated balance as a string.
   */
  async addToBalance(
    tx: DrizzleDB,
    walletId: string,
    amount: string,
  ): Promise<string> {
    const rows = await tx
      .update(wallets)
      .set({
        balance: sql`${wallets.balance} + ${amount}::numeric`,
        updatedAt: new Date(),
      })
      .where(eq(wallets.id, walletId))
      .returning({ balance: wallets.balance });

    return rows[0].balance!;
  }

  /**
   * Subtract amount from wallet balance using SQL arithmetic for precision.
   * Returns the updated balance as a string.
   * The CHECK(balance >= 0) constraint in the DB is the final safety net.
   */
  async subtractFromBalance(
    tx: DrizzleDB,
    walletId: string,
    amount: string,
  ): Promise<string> {
    const rows = await tx
      .update(wallets)
      .set({
        balance: sql`${wallets.balance} - ${amount}::numeric`,
        updatedAt: new Date(),
      })
      .where(eq(wallets.id, walletId))
      .returning({ balance: wallets.balance });

    return rows[0].balance!;
  }

  // ─── Transactions ────────────────────────────────────────────────────────

  /** Insert a new transaction record. */
  async insertTransaction(
    tx: DrizzleDB,
    data: TransactionInsert,
  ): Promise<Transaction> {
    const rows = await tx.insert(transactions).values(data).returning();
    return rows[0];
  }

  /**
   * Get the total charged amount for a user+currency for today (UTC).
   * Returns a decimal string. Used for daily limit validation.
   */
  async getDailyChargeTotal(
    tx: DrizzleDB,
    userId: string,
    currency: string,
  ): Promise<string> {
    const result = await tx
      .select({
        total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.currency, currency),
          eq(transactions.type, TransactionType.CHARGE),
          gte(
            transactions.createdAt,
            sql`DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC')`,
          ),
          lt(
            transactions.createdAt,
            sql`DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 day'`,
          ),
        ),
      );

    return result[0]?.total ?? '0';
  }

  /**
   * Check if adding a new charge would exceed the daily limit.
   * Uses SQL arithmetic for precision — avoids floating-point comparison issues.
   */
  async isDailyLimitExceeded(
    tx: DrizzleDB,
    userId: string,
    currency: string,
    newAmount: string,
    limit: string,
  ): Promise<{ exceeded: boolean; currentTotal: string }> {
    const result = await tx
      .select({
        total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)`,
        exceeded: sql<boolean>`COALESCE(SUM(${transactions.amount}), 0) + ${newAmount}::numeric > ${limit}::numeric`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.currency, currency),
          eq(transactions.type, TransactionType.CHARGE),
          gte(
            transactions.createdAt,
            sql`DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC')`,
          ),
          lt(
            transactions.createdAt,
            sql`DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 day'`,
          ),
        ),
      );

    return {
      exceeded: result[0]?.exceeded ?? false,
      currentTotal: result[0]?.total ?? '0',
    };
  }

  // ─── Read-only queries ───────────────────────────────────────────────────

  /** Find all wallets for a user, optionally filtered by currency. */
  async findWallets(userId: string, currency?: string): Promise<Wallet[]> {
    const conditions = [eq(wallets.userId, userId)];
    if (currency) {
      conditions.push(eq(wallets.currency, currency));
    }
    return this.db.select().from(wallets).where(and(...conditions));
  }

  /** Get the most recent transactions for a user, ordered by created_at DESC. */
  async getRecentTransactions(
    userId: string,
    limit: number,
  ): Promise<Transaction[]> {
    if (limit <= 0) return [];
    return this.db
      .select()
      .from(transactions)
      .where(eq(transactions.userId, userId))
      .orderBy(desc(transactions.createdAt))
      .limit(limit);
  }
}
