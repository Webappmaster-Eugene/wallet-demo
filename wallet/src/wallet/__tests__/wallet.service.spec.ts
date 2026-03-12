import { Test, TestingModule } from '@nestjs/testing';
import { WalletService } from '../wallet.service';
import { WalletRepository } from '../wallet.repository';
import { TransactionType } from '../../common/enums';
import {
  InsufficientFundsError,
  LimitExceededError,
  WalletNotFoundError,
  IdempotencyKeyConflictError,
  UserNotFoundError,
} from '../../common/errors/wallet.errors';
import { Transaction, Wallet, User } from '../../database/schema';

// ─── Mock helpers ─────────────────────────────────────────────────────────────

const USER_ID = '00000000-0000-0000-0000-000000000001';
const WALLET_ID = '00000000-0000-0000-0000-000000000010';

function mockUser(overrides: Partial<User> = {}): User {
  return {
    id: USER_ID,
    email: 'test@example.com',
    name: 'Test User',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function mockWallet(overrides: Partial<Wallet> = {}): Wallet {
  return {
    id: WALLET_ID,
    userId: USER_ID,
    currency: 'RUB',
    balance: '5000.0000000000',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function mockTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: '00000000-0000-0000-0000-000000000100',
    walletId: WALLET_ID,
    userId: USER_ID,
    type: TransactionType.TOPUP,
    amount: '100.0000000000',
    currency: 'RUB',
    idempotencyKey: 'key-1',
    reason: null,
    balanceBefore: '5000.0000000000',
    balanceAfter: '5100.0000000000',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

// ─── Mock repository ──────────────────────────────────────────────────────────

function createMockRepository() {
  return {
    withinTransaction: jest.fn((fn: any) => fn({})),
    findUserById: jest.fn(),
    findTransactionByIdempotencyKey: jest.fn(),
    findTransactionByIdempotencyKeyNoTx: jest.fn(),
    findWalletForUpdate: jest.fn(),
    createWallet: jest.fn(),
    addToBalance: jest.fn(),
    subtractFromBalance: jest.fn(),
    insertTransaction: jest.fn(),
    getDailyChargeTotal: jest.fn(),
    isDailyLimitExceeded: jest.fn(),
    findWallets: jest.fn(),
    getRecentTransactions: jest.fn(),
  };
}

type MockRepo = ReturnType<typeof createMockRepository>;

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('WalletService', () => {
  let service: WalletService;
  let repo: MockRepo;

  beforeEach(async () => {
    // Set env vars before service initialization
    process.env.DAILY_CHARGE_LIMIT = '10000';
    process.env.PORT = '3000';

    repo = createMockRepository();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletService,
        { provide: WalletRepository, useValue: repo },
      ],
    }).compile();

    service = module.get<WalletService>(WalletService);
  });

  // ── Topup ──────────────────────────────────────────────────────────────

  describe('topup', () => {
    it('should create a new wallet and topup successfully', async () => {
      const newWallet = mockWallet({ balance: '0.0000000000' });
      const txRecord = mockTransaction({
        balanceBefore: '0.0000000000',
        balanceAfter: '100.0000000000',
      });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(mockUser());
      repo.findWalletForUpdate.mockResolvedValue(undefined);
      repo.createWallet.mockResolvedValue(newWallet);
      repo.addToBalance.mockResolvedValue('100.0000000000');
      repo.insertTransaction.mockResolvedValue(txRecord);

      const result = await service.topup(USER_ID, 100, 'RUB', 'key-1');

      expect(result.transactionId).toBe(txRecord.id);
      expect(result.amount).toBe(100);
      expect(result.balanceAfter).toBe(100);
      expect(result.idempotentReplay).toBe(false);
      expect(result.type).toBe(TransactionType.TOPUP);
      expect(repo.createWallet).toHaveBeenCalled();
    });

    it('should topup existing wallet without creating new one', async () => {
      const wallet = mockWallet({ balance: '5000.0000000000' });
      const txRecord = mockTransaction({
        amount: '250.5000000000',
        balanceBefore: '5000.0000000000',
        balanceAfter: '5250.5000000000',
      });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(mockUser());
      repo.findWalletForUpdate.mockResolvedValue(wallet);
      repo.addToBalance.mockResolvedValue('5250.5000000000');
      repo.insertTransaction.mockResolvedValue(txRecord);

      const result = await service.topup(USER_ID, 250.5, 'RUB', 'key-2');

      expect(result.amount).toBe(250.5);
      expect(result.balanceBefore).toBe(5000);
      expect(result.balanceAfter).toBe(5250.5);
      expect(repo.createWallet).not.toHaveBeenCalled();
    });

    it('should return idempotent replay for duplicate key with same params', async () => {
      const existing = mockTransaction({
        amount: '100.0000000000',
        currency: 'RUB',
        type: TransactionType.TOPUP,
      });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(existing);

      const result = await service.topup(USER_ID, 100, 'RUB', 'key-1');

      expect(result.idempotentReplay).toBe(true);
      expect(result.transactionId).toBe(existing.id);
      expect(repo.findWalletForUpdate).not.toHaveBeenCalled();
      expect(repo.addToBalance).not.toHaveBeenCalled();
    });

    it('should throw IdempotencyKeyConflictError for same key with different params', async () => {
      const existing = mockTransaction({
        amount: '200.0000000000', // different amount
        currency: 'RUB',
        type: TransactionType.TOPUP,
      });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(existing);

      await expect(
        service.topup(USER_ID, 100, 'RUB', 'key-1'),
      ).rejects.toThrow(IdempotencyKeyConflictError);
    });

    it('should throw UserNotFoundError if user does not exist', async () => {
      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(undefined);

      await expect(
        service.topup(USER_ID, 100, 'RUB', 'key-1'),
      ).rejects.toThrow(UserNotFoundError);
    });

    it('should normalize currency to uppercase', async () => {
      const wallet = mockWallet();
      const txRecord = mockTransaction();

      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(mockUser());
      repo.findWalletForUpdate.mockResolvedValue(wallet);
      repo.addToBalance.mockResolvedValue('5100.0000000000');
      repo.insertTransaction.mockResolvedValue(txRecord);

      await service.topup(USER_ID, 100, 'rub', 'key-3');

      expect(repo.findWalletForUpdate).toHaveBeenCalledWith(
        expect.anything(),
        USER_ID,
        'RUB', // normalized
      );
    });
  });

  // ── Charge ─────────────────────────────────────────────────────────────

  describe('charge', () => {
    it('should charge successfully when balance is sufficient and within limit', async () => {
      const wallet = mockWallet({ balance: '5000.0000000000' });
      const txRecord = mockTransaction({
        type: TransactionType.CHARGE,
        amount: '1000.0000000000',
        balanceBefore: '5000.0000000000',
        balanceAfter: '4000.0000000000',
        reason: 'test',
      });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(mockUser());
      repo.findWalletForUpdate.mockResolvedValue(wallet);
      repo.isDailyLimitExceeded.mockResolvedValue({
        exceeded: false,
        currentTotal: '0',
      });
      repo.subtractFromBalance.mockResolvedValue('4000.0000000000');
      repo.insertTransaction.mockResolvedValue(txRecord);

      const result = await service.charge(
        USER_ID,
        1000,
        'RUB',
        'charge-key-1',
        'test',
      );

      expect(result.amount).toBe(1000);
      expect(result.balanceBefore).toBe(5000);
      expect(result.balanceAfter).toBe(4000);
      expect(result.type).toBe(TransactionType.CHARGE);
      expect(result.reason).toBe('test');
      expect(result.idempotentReplay).toBe(false);
    });

    it('should throw InsufficientFundsError when balance is too low', async () => {
      const wallet = mockWallet({ balance: '100.0000000000' });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(mockUser());
      repo.findWalletForUpdate.mockResolvedValue(wallet);

      await expect(
        service.charge(USER_ID, 500, 'RUB', 'charge-key-2', 'test'),
      ).rejects.toThrow(InsufficientFundsError);

      expect(repo.isDailyLimitExceeded).not.toHaveBeenCalled();
      expect(repo.subtractFromBalance).not.toHaveBeenCalled();
    });

    it('should throw LimitExceededError when daily limit is exceeded', async () => {
      const wallet = mockWallet({ balance: '50000.0000000000' });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(mockUser());
      repo.findWalletForUpdate.mockResolvedValue(wallet);
      repo.isDailyLimitExceeded.mockResolvedValue({
        exceeded: true,
        currentTotal: '9500.0000000000',
      });

      await expect(
        service.charge(USER_ID, 1000, 'RUB', 'charge-key-3', 'over limit'),
      ).rejects.toThrow(LimitExceededError);

      expect(repo.subtractFromBalance).not.toHaveBeenCalled();
    });

    it('should throw WalletNotFoundError when wallet does not exist', async () => {
      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(mockUser());
      repo.findWalletForUpdate.mockResolvedValue(undefined);

      await expect(
        service.charge(USER_ID, 100, 'RUB', 'charge-key-4', 'test'),
      ).rejects.toThrow(WalletNotFoundError);
    });

    it('should return idempotent replay for duplicate charge key', async () => {
      const existing = mockTransaction({
        type: TransactionType.CHARGE,
        amount: '500.0000000000',
        reason: 'purchase',
      });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(existing);

      const result = await service.charge(
        USER_ID,
        500,
        'RUB',
        'key-1',
        'purchase',
      );

      expect(result.idempotentReplay).toBe(true);
      expect(repo.findWalletForUpdate).not.toHaveBeenCalled();
    });

    it('should throw UserNotFoundError if user does not exist', async () => {
      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(undefined);

      await expect(
        service.charge(USER_ID, 100, 'RUB', 'charge-key-5', 'test'),
      ).rejects.toThrow(UserNotFoundError);
    });
  });

  // ── getBalance ─────────────────────────────────────────────────────────

  describe('getBalance', () => {
    it('should return wallets and transactions', async () => {
      const wallet = mockWallet();
      const txn = mockTransaction();

      repo.findWallets.mockResolvedValue([wallet]);
      repo.getRecentTransactions.mockResolvedValue([txn]);

      const result = await service.getBalance(USER_ID, 'RUB', 5);

      expect(result.userId).toBe(USER_ID);
      expect(result.wallets).toHaveLength(1);
      expect(result.wallets[0].currency).toBe('RUB');
      expect(result.wallets[0].balance).toBe(5000);
      expect(result.transactions).toHaveLength(1);
    });

    it('should return wallets with no transactions when limit is 0', async () => {
      repo.findWallets.mockResolvedValue([mockWallet()]);
      repo.getRecentTransactions.mockResolvedValue([]);

      const result = await service.getBalance(USER_ID, undefined, 0);

      expect(result.wallets).toHaveLength(1);
      expect(result.transactions).toHaveLength(0);
    });

    it('should throw WalletNotFoundError when no wallets exist', async () => {
      repo.findWallets.mockResolvedValue([]);

      await expect(service.getBalance(USER_ID)).rejects.toThrow(
        WalletNotFoundError,
      );
    });

    it('should normalize currency in query', async () => {
      repo.findWallets.mockResolvedValue([mockWallet()]);
      repo.getRecentTransactions.mockResolvedValue([]);

      await service.getBalance(USER_ID, 'rub', 0);

      expect(repo.findWallets).toHaveBeenCalledWith(USER_ID, 'RUB');
    });
  });

  // ── Race condition recovery (unique violation) ────────────────────────

  describe('idempotency race condition recovery', () => {
    it('should recover from unique violation on topup by re-reading winning transaction', async () => {
      const uniqueError = Object.assign(new Error('unique_violation'), { code: '23505' });
      const winnerTx = mockTransaction({
        amount: '100.0000000000',
        currency: 'RUB',
        type: TransactionType.TOPUP,
      });

      // withinTransaction throws unique violation
      repo.withinTransaction.mockRejectedValue(uniqueError);
      // Re-read outside transaction finds the winning row
      repo.findTransactionByIdempotencyKeyNoTx.mockResolvedValue(winnerTx);

      const result = await service.topup(USER_ID, 100, 'RUB', 'key-1');

      expect(result.idempotentReplay).toBe(true);
      expect(result.transactionId).toBe(winnerTx.id);
      expect(repo.findTransactionByIdempotencyKeyNoTx).toHaveBeenCalledWith('key-1');
    });

    it('should recover from unique violation on charge by re-reading winning transaction', async () => {
      const uniqueError = Object.assign(new Error('unique_violation'), { code: '23505' });
      const winnerTx = mockTransaction({
        amount: '500.0000000000',
        currency: 'RUB',
        type: TransactionType.CHARGE,
        reason: 'purchase',
      });

      repo.withinTransaction.mockRejectedValue(uniqueError);
      repo.findTransactionByIdempotencyKeyNoTx.mockResolvedValue(winnerTx);

      const result = await service.charge(USER_ID, 500, 'RUB', 'key-1', 'purchase');

      expect(result.idempotentReplay).toBe(true);
      expect(result.transactionId).toBe(winnerTx.id);
    });

    it('should throw conflict when race recovery finds mismatched params', async () => {
      const uniqueError = Object.assign(new Error('unique_violation'), { code: '23505' });
      const winnerTx = mockTransaction({
        amount: '999.0000000000', // different amount
        currency: 'RUB',
        type: TransactionType.TOPUP,
      });

      repo.withinTransaction.mockRejectedValue(uniqueError);
      repo.findTransactionByIdempotencyKeyNoTx.mockResolvedValue(winnerTx);

      await expect(
        service.topup(USER_ID, 100, 'RUB', 'key-1'),
      ).rejects.toThrow(IdempotencyKeyConflictError);
    });

    it('should rethrow original error if race recovery finds no transaction', async () => {
      const uniqueError = Object.assign(new Error('unique_violation'), { code: '23505' });

      repo.withinTransaction.mockRejectedValue(uniqueError);
      repo.findTransactionByIdempotencyKeyNoTx.mockResolvedValue(undefined);

      await expect(
        service.topup(USER_ID, 100, 'RUB', 'key-1'),
      ).rejects.toThrow('unique_violation');
    });

    it('should rethrow non-unique-violation errors without recovery attempt', async () => {
      const otherError = new Error('connection lost');

      repo.withinTransaction.mockRejectedValue(otherError);

      await expect(
        service.topup(USER_ID, 100, 'RUB', 'key-1'),
      ).rejects.toThrow('connection lost');

      expect(repo.findTransactionByIdempotencyKeyNoTx).not.toHaveBeenCalled();
    });
  });

  // ── Idempotency reason mismatch ──────────────────────────────────────

  describe('idempotency reason validation', () => {
    it('should throw conflict when charge idempotent replay has different reason', async () => {
      const existing = mockTransaction({
        type: TransactionType.CHARGE,
        amount: '500.0000000000',
        reason: 'original reason',
      });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(existing);

      await expect(
        service.charge(USER_ID, 500, 'RUB', 'key-1', 'different reason'),
      ).rejects.toThrow(IdempotencyKeyConflictError);
    });
  });

  // ── Crypto amounts ─────────────────────────────────────────────────────

  describe('crypto amounts (numeric precision)', () => {
    it('should handle small BTC topup correctly', async () => {
      const wallet = mockWallet({
        currency: 'BTC',
        balance: '0.0050000000',
      });
      const txRecord = mockTransaction({
        type: TransactionType.TOPUP,
        amount: '0.0012300000',
        currency: 'BTC',
        balanceBefore: '0.0050000000',
        balanceAfter: '0.0062300000',
      });

      repo.findTransactionByIdempotencyKey.mockResolvedValue(undefined);
      repo.findUserById.mockResolvedValue(mockUser());
      repo.findWalletForUpdate.mockResolvedValue(wallet);
      repo.addToBalance.mockResolvedValue('0.0062300000');
      repo.insertTransaction.mockResolvedValue(txRecord);

      const result = await service.topup(USER_ID, 0.00123, 'BTC', 'btc-key');

      expect(result.amount).toBeCloseTo(0.00123, 10);
      expect(result.balanceAfter).toBeCloseTo(0.00623, 10);
      expect(result.currency).toBe('BTC');
    });
  });
});
