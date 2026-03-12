import {
  pgTable,
  uuid,
  varchar,
  numeric,
  timestamp,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { AMOUNT_PRECISION, AMOUNT_SCALE } from '../common/constants';

// ─── Users ───────────────────────────────────────────────────────────────────

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: varchar('email', { length: 255 }).notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
}, (table) => [
  uniqueIndex('uq_users_email').on(table.email),
]);

// ─── Wallets ─────────────────────────────────────────────────────────────────

export const wallets = pgTable(
  'wallets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    currency: varchar('currency', { length: 10 }).notNull(),
    balance: numeric('balance', {
      precision: AMOUNT_PRECISION,
      scale: AMOUNT_SCALE,
    })
      .notNull()
      .default('0'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_wallets_user_currency').on(table.userId, table.currency),
    check('balance_non_negative', sql`${table.balance} >= 0`),
  ],
);

// ─── Transactions ────────────────────────────────────────────────────────────

export const transactions = pgTable(
  'transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    type: varchar('type', { length: 20 }).notNull(),
    amount: numeric('amount', {
      precision: AMOUNT_PRECISION,
      scale: AMOUNT_SCALE,
    }).notNull(),
    currency: varchar('currency', { length: 10 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    reason: varchar('reason', { length: 500 }),
    balanceBefore: numeric('balance_before', {
      precision: AMOUNT_PRECISION,
      scale: AMOUNT_SCALE,
    }).notNull(),
    balanceAfter: numeric('balance_after', {
      precision: AMOUNT_PRECISION,
      scale: AMOUNT_SCALE,
    }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_transactions_idempotency_key').on(table.idempotencyKey),
    index('idx_transactions_daily_charges')
      .on(table.userId, table.currency, table.createdAt)
      .where(sql`${table.type} = 'CHARGE'`),
    index('idx_transactions_user_created').on(table.userId, table.createdAt),
  ],
);

// ─── Type aliases ────────────────────────────────────────────────────────────

export type User = typeof users.$inferSelect;
export type Wallet = typeof wallets.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
