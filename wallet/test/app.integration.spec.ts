import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { AppModule } from '../src/app.module';
import { GlobalExceptionFilter } from '../src/common/filters/http-exception.filter';
import * as schema from '../src/database/schema';

/**
 * Integration tests — run against real PostgreSQL.
 *
 * Requires:
 *   DATABASE_URL=postgres://wallet:wallet_secret@localhost:5433/wallet
 *
 * The test suite:
 *   1. Cleans DB before all tests
 *   2. Seeds a test user
 *   3. Runs through all business scenarios
 *   4. Cleans up after itself
 */
describe('Wallet Service (Integration)', () => {
  let app: INestApplication;
  let pool: Pool;
  let testUserId: string;

  const DATABASE_URL =
    process.env.DATABASE_URL ||
    'postgres://wallet:wallet_secret@localhost:5433/wallet';

  beforeAll(async () => {
    process.env.DATABASE_URL = DATABASE_URL;
    process.env.DAILY_CHARGE_LIMIT = '10000';
    process.env.PORT = '3847'; // arbitrary port (not used — supertest binds internally)

    // Clean the database
    pool = new Pool({ connectionString: DATABASE_URL });
    await pool.query('DELETE FROM transactions');
    await pool.query('DELETE FROM wallets');
    await pool.query('DELETE FROM users');

    // Create a test user
    const db = drizzle(pool, { schema });
    const [user] = await db
      .insert(schema.users)
      .values({ email: 'integration@test.com', name: 'Integration Tester' })
      .returning();
    testUserId = user.id;

    // Build NestJS app
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: false },
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  }, 30_000);

  afterAll(async () => {
    // Clean up
    await pool.query('DELETE FROM transactions');
    await pool.query('DELETE FROM wallets');
    await pool.query('DELETE FROM users');
    await pool.end();
    await app.close();
  });

  // ── Health ──────────────────────────────────────────────────────────────

  describe('GET /health', () => {
    it('should return ok', () => {
      return request(app.getHttpServer())
        .get('/health')
        .expect(200)
        .expect({ status: 'ok' });
    });
  });

  // ── Validation ─────────────────────────────────────────────────────────

  describe('Input validation', () => {
    it('should reject topup with negative amount', () => {
      return request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: -100,
          currency: 'RUB',
          idempotencyKey: 'neg-1',
        })
        .expect(400);
    });

    it('should reject topup with amount = 0', () => {
      return request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 0,
          currency: 'RUB',
          idempotencyKey: 'zero-1',
        })
        .expect(400);
    });

    it('should reject topup with invalid UUID', () => {
      return request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: 'not-a-uuid',
          amount: 100,
          currency: 'RUB',
          idempotencyKey: 'bad-uuid-1',
        })
        .expect(400);
    });

    it('should reject topup with extra fields (forbidNonWhitelisted)', () => {
      return request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 100,
          currency: 'RUB',
          idempotencyKey: 'extra-1',
          hackerField: 'DROP TABLE users',
        })
        .expect(400);
    });

    it('should reject topup with amount exceeding MAX_TRANSACTION_AMOUNT', () => {
      return request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 2_000_000_000,
          currency: 'RUB',
          idempotencyKey: 'huge-1',
        })
        .expect(400);
    });
  });

  // ── Topup ──────────────────────────────────────────────────────────────

  describe('POST /topup', () => {
    it('should create wallet and topup for new user+currency', async () => {
      const res = await request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 5000,
          currency: 'RUB',
          idempotencyKey: 'int-topup-1',
        })
        .expect(201);

      expect(res.body.transactionId).toBeDefined();
      expect(res.body.type).toBe('TOPUP');
      expect(res.body.amount).toBe(5000);
      expect(res.body.balanceBefore).toBe(0);
      expect(res.body.balanceAfter).toBe(5000);
      expect(res.body.idempotentReplay).toBe(false);
    });

    it('should return idempotent replay (200) for same key+params', async () => {
      const res = await request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 5000,
          currency: 'RUB',
          idempotencyKey: 'int-topup-1',
        })
        .expect(200);

      expect(res.body.idempotentReplay).toBe(true);
      expect(res.body.amount).toBe(5000);
    });

    it('should return 409 for same key with different params', async () => {
      const res = await request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 999,
          currency: 'RUB',
          idempotencyKey: 'int-topup-1',
        })
        .expect(409);

      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    });

    it('should topup again with different key', async () => {
      const res = await request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 3000,
          currency: 'RUB',
          idempotencyKey: 'int-topup-2',
        })
        .expect(201);

      expect(res.body.balanceBefore).toBe(5000);
      expect(res.body.balanceAfter).toBe(8000);
    });

    it('should return 404 for non-existent user', async () => {
      const res = await request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: '00000000-0000-0000-0000-000000000000',
          amount: 100,
          currency: 'RUB',
          idempotencyKey: 'int-topup-nouser',
        })
        .expect(404);

      expect(res.body.error.code).toBe('USER_NOT_FOUND');
    });
  });

  // ── Charge ─────────────────────────────────────────────────────────────

  describe('POST /charge', () => {
    it('should charge successfully', async () => {
      const res = await request(app.getHttpServer())
        .post('/charge')
        .send({
          userId: testUserId,
          amount: 2000,
          currency: 'RUB',
          idempotencyKey: 'int-charge-1',
          reason: 'Test purchase',
        })
        .expect(201);

      expect(res.body.type).toBe('CHARGE');
      expect(res.body.amount).toBe(2000);
      expect(res.body.balanceBefore).toBe(8000);
      expect(res.body.balanceAfter).toBe(6000);
      expect(res.body.reason).toBe('Test purchase');
    });

    it('should return 422 for insufficient funds', async () => {
      const res = await request(app.getHttpServer())
        .post('/charge')
        .send({
          userId: testUserId,
          amount: 999999,
          currency: 'RUB',
          idempotencyKey: 'int-charge-big',
          reason: 'Too much',
        })
        .expect(422);

      expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    });

    it('should return 404 for non-existent wallet (different currency)', async () => {
      const res = await request(app.getHttpServer())
        .post('/charge')
        .send({
          userId: testUserId,
          amount: 1,
          currency: 'EUR',
          idempotencyKey: 'int-charge-eur',
          reason: 'No wallet',
        })
        .expect(404);

      expect(res.body.error.code).toBe('WALLET_NOT_FOUND');
    });

    it('should enforce daily charge limit', async () => {
      // Current state: balance = 6000, already charged 2000 today.
      // Top up extra so balance won't be the bottleneck.
      await request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 10000,
          currency: 'RUB',
          idempotencyKey: 'int-topup-limit-boost',
        })
        .expect(201);

      // Charge 5000 more (total today: 2000 + 5000 = 7000)
      await request(app.getHttpServer())
        .post('/charge')
        .send({
          userId: testUserId,
          amount: 5000,
          currency: 'RUB',
          idempotencyKey: 'int-charge-limit-1',
          reason: 'More spending',
        })
        .expect(201);

      // Now daily total is 7000, try 3001 → exceeds 10000 limit
      const res = await request(app.getHttpServer())
        .post('/charge')
        .send({
          userId: testUserId,
          amount: 3001,
          currency: 'RUB',
          idempotencyKey: 'int-charge-limit-2',
          reason: 'Over limit',
        })
        .expect(422);

      expect(res.body.error.code).toBe('LIMIT_EXCEEDED');
    });
  });

  // ── Balance ────────────────────────────────────────────────────────────

  describe('GET /balance', () => {
    it('should return balance and transactions', async () => {
      const res = await request(app.getHttpServer())
        .get(`/balance?userId=${testUserId}&limit=10`)
        .expect(200);

      expect(res.body.userId).toBe(testUserId);
      expect(res.body.wallets).toHaveLength(1);
      expect(res.body.wallets[0].currency).toBe('RUB');
      expect(res.body.wallets[0].balance).toBe(11000); // 5000 + 3000 + 10000 - 2000 - 5000
      expect(res.body.transactions.length).toBeGreaterThan(0);
    });

    it('should return 0 transactions when limit=0', async () => {
      const res = await request(app.getHttpServer())
        .get(`/balance?userId=${testUserId}&limit=0`)
        .expect(200);

      expect(res.body.transactions).toHaveLength(0);
    });

    it('should return 404 for user with no wallets', async () => {
      // Create a user with no wallets
      const db = drizzle(pool, { schema });
      const [noWalletUser] = await db
        .insert(schema.users)
        .values({ email: 'nowallet@test.com', name: 'No Wallet' })
        .returning();

      await request(app.getHttpServer())
        .get(`/balance?userId=${noWalletUser.id}`)
        .expect(404);
    });

    it('should normalize currency filter', async () => {
      const res = await request(app.getHttpServer())
        .get(`/balance?userId=${testUserId}&currency=rub`)
        .expect(200);

      expect(res.body.wallets[0].currency).toBe('RUB');
    });
  });

  // ── Crypto amounts ─────────────────────────────────────────────────────

  describe('Crypto (BTC) operations', () => {
    it('should handle small BTC topup', async () => {
      const res = await request(app.getHttpServer())
        .post('/topup')
        .send({
          userId: testUserId,
          amount: 0.00123,
          currency: 'BTC',
          idempotencyKey: 'int-btc-topup-1',
        })
        .expect(201);

      expect(res.body.amount).toBeCloseTo(0.00123, 8);
      expect(res.body.balanceAfter).toBeCloseTo(0.00123, 8);
    });

    it('should handle BTC charge with precision', async () => {
      const res = await request(app.getHttpServer())
        .post('/charge')
        .send({
          userId: testUserId,
          amount: 0.0001,
          currency: 'BTC',
          idempotencyKey: 'int-btc-charge-1',
          reason: 'Transfer fee',
        })
        .expect(201);

      expect(res.body.amount).toBeCloseTo(0.0001, 8);
      expect(res.body.balanceAfter).toBeCloseTo(0.00113, 8);
    });
  });
});
