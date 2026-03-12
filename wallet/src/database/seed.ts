import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

/**
 * Seed script — populates the database with realistic test data.
 * Run: npx ts-node src/database/seed.ts
 *
 * Creates:
 *  - 4 users
 *  - 6 wallets (RUB, USD, BTC)
 *  - ~12 transactions (mix of TOPUP and CHARGE)
 */
async function seed(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set');
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema });

  console.log('Seeding database...');

  // ── Users ──────────────────────────────────────────────────────────────

  const [alice, bob, carol, dave] = await db
    .insert(schema.users)
    .values([
      { email: 'alice@example.com', name: 'Alice Ivanova' },
      { email: 'bob@example.com', name: 'Bob Petrov' },
      { email: 'carol@example.com', name: 'Carol Sidorova' },
      { email: 'dave@example.com', name: 'Dave Kuznetsov' },
    ])
    .returning();

  console.log(`Created ${4} users`);

  // ── Wallets ────────────────────────────────────────────────────────────

  const [aliceRub, aliceUsd, bobRub, bobBtc, carolRub, daveRub] = await db
    .insert(schema.wallets)
    .values([
      { userId: alice.id, currency: 'RUB', balance: '15000.00' },
      { userId: alice.id, currency: 'USD', balance: '250.50' },
      { userId: bob.id, currency: 'RUB', balance: '8500.00' },
      { userId: bob.id, currency: 'BTC', balance: '0.0045000000' },
      { userId: carol.id, currency: 'RUB', balance: '42000.00' },
      { userId: dave.id, currency: 'RUB', balance: '1200.00' },
    ])
    .returning();

  console.log(`Created ${6} wallets`);

  // ── Transactions ───────────────────────────────────────────────────────

  const txns = await db
    .insert(schema.transactions)
    .values([
      // Alice RUB: initial topup
      {
        walletId: aliceRub.id,
        userId: alice.id,
        type: 'TOPUP',
        amount: '20000.00',
        currency: 'RUB',
        idempotencyKey: 'seed-topup-alice-rub-1',
        balanceBefore: '0.00',
        balanceAfter: '20000.00',
      },
      // Alice RUB: grocery charge
      {
        walletId: aliceRub.id,
        userId: alice.id,
        type: 'CHARGE',
        amount: '3500.00',
        currency: 'RUB',
        idempotencyKey: 'seed-charge-alice-rub-1',
        reason: 'Grocery shopping',
        balanceBefore: '20000.00',
        balanceAfter: '16500.00',
      },
      // Alice RUB: subscription charge
      {
        walletId: aliceRub.id,
        userId: alice.id,
        type: 'CHARGE',
        amount: '1500.00',
        currency: 'RUB',
        idempotencyKey: 'seed-charge-alice-rub-2',
        reason: 'Monthly subscription',
        balanceBefore: '16500.00',
        balanceAfter: '15000.00',
      },
      // Alice USD: topup
      {
        walletId: aliceUsd.id,
        userId: alice.id,
        type: 'TOPUP',
        amount: '300.00',
        currency: 'USD',
        idempotencyKey: 'seed-topup-alice-usd-1',
        balanceBefore: '0.00',
        balanceAfter: '300.00',
      },
      // Alice USD: charge
      {
        walletId: aliceUsd.id,
        userId: alice.id,
        type: 'CHARGE',
        amount: '49.50',
        currency: 'USD',
        idempotencyKey: 'seed-charge-alice-usd-1',
        reason: 'Online purchase',
        balanceBefore: '300.00',
        balanceAfter: '250.50',
      },
      // Bob RUB: topup
      {
        walletId: bobRub.id,
        userId: bob.id,
        type: 'TOPUP',
        amount: '10000.00',
        currency: 'RUB',
        idempotencyKey: 'seed-topup-bob-rub-1',
        balanceBefore: '0.00',
        balanceAfter: '10000.00',
      },
      // Bob RUB: charge
      {
        walletId: bobRub.id,
        userId: bob.id,
        type: 'CHARGE',
        amount: '1500.00',
        currency: 'RUB',
        idempotencyKey: 'seed-charge-bob-rub-1',
        reason: 'Taxi ride',
        balanceBefore: '10000.00',
        balanceAfter: '8500.00',
      },
      // Bob BTC: topup
      {
        walletId: bobBtc.id,
        userId: bob.id,
        type: 'TOPUP',
        amount: '0.0050000000',
        currency: 'BTC',
        idempotencyKey: 'seed-topup-bob-btc-1',
        balanceBefore: '0.0000000000',
        balanceAfter: '0.0050000000',
      },
      // Bob BTC: small charge
      {
        walletId: bobBtc.id,
        userId: bob.id,
        type: 'CHARGE',
        amount: '0.0005000000',
        currency: 'BTC',
        idempotencyKey: 'seed-charge-bob-btc-1',
        reason: 'Transfer fee',
        balanceBefore: '0.0050000000',
        balanceAfter: '0.0045000000',
      },
      // Carol RUB: large topup
      {
        walletId: carolRub.id,
        userId: carol.id,
        type: 'TOPUP',
        amount: '50000.00',
        currency: 'RUB',
        idempotencyKey: 'seed-topup-carol-rub-1',
        balanceBefore: '0.00',
        balanceAfter: '50000.00',
      },
      // Carol RUB: charge
      {
        walletId: carolRub.id,
        userId: carol.id,
        type: 'CHARGE',
        amount: '8000.00',
        currency: 'RUB',
        idempotencyKey: 'seed-charge-carol-rub-1',
        reason: 'Electronics purchase',
        balanceBefore: '50000.00',
        balanceAfter: '42000.00',
      },
      // Dave RUB: topup
      {
        walletId: daveRub.id,
        userId: dave.id,
        type: 'TOPUP',
        amount: '1200.00',
        currency: 'RUB',
        idempotencyKey: 'seed-topup-dave-rub-1',
        balanceBefore: '0.00',
        balanceAfter: '1200.00',
      },
    ])
    .returning();

  console.log(`Created ${txns.length} transactions`);
  console.log('Seed completed successfully!');

  await pool.end();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
