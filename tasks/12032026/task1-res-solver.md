# Отчёт: Рефакторинг сервиса Wallet — users, numeric, тесты, документация

**Дата**: 2026-03-12

---

## 1. Выполненные задачи

### 1.1 Добавлена таблица users

Создана таблица `users` с полями:
- `id` (UUID, PK) — первичный ключ
- `email` (VARCHAR 255, UNIQUE) — email пользователя
- `name` (VARCHAR 255) — имя пользователя
- `created_at` (TIMESTAMPTZ)

Поле `user_id` в таблицах `wallets` и `transactions` теперь:
- Тип `UUID` (вместо `VARCHAR(255)`)
- Является **внешним ключом** (`REFERENCES users(id)`)
- Валидируется как UUID на уровне DTO (`@IsUUID()`)

Это обеспечивает **referential integrity** — невозможно создать кошелёк или транзакцию для несуществующего пользователя.

### 1.2 Изменён тип amount на numeric(20,10)

Все поля сумм (`balance`, `amount`, `balance_before`, `balance_after`) изменены с `BIGINT` (минорные единицы) на `NUMERIC(20,10)`.

**Что изменилось:**
- Убрана конвертация `toMinorUnits/toMajorUnits`
- Суммы хранятся как есть (100.50 RUB, 0.00000001 BTC)
- В TypeScript: Drizzle возвращает `string` (не `bigint`)
- Арифметика (сложение/вычитание баланса, проверка лимита) выполняется в SQL через `::numeric` кастинг — для точности
- Конфигурация лимита: `DAILY_CHARGE_LIMIT=10000` (вместо `DAILY_CHARGE_LIMIT_MINOR_UNITS=1000000`)

**Новые хелперы:**
- `numberToDecimal(amount)` — `Number → string` (через `toFixed(10)`, без scientific notation)
- `decimalToNumber(value)` — `string → Number` (для API-ответов)
- `decimalEquals(a, b)` — сравнение через нормализацию к одинаковому `toFixed`
- `decimalGte(a, b)` — `a >= b` для проверки баланса
- `formatAmount(value)` — форматирование для error messages

### 1.3 Рефакторинг — вынос в отдельные файлы

| До | После | Что содержит |
|----|-------|-------------|
| `wallet.service.ts` | `common/types/index.ts` | `TransactionResponse`, `BalanceResponse`, `TransactionInsert` |
| `wallet.service.ts` | `common/helpers/index.ts` | `normalizeCurrency`, `isUniqueViolation`, `numberToDecimal`, etc. |
| `wallet.service.ts` | `common/enums/index.ts` | `TransactionType` enum |
| `wallet.repository.ts` | `common/types/index.ts` | `TransactionInsert` interface |
| `wallet/errors/` | `common/errors/wallet.errors.ts` | Все domain errors + `UserNotFoundError` |
| (new) | `common/constants/index.ts` | `DEFAULT_DAILY_CHARGE_LIMIT`, `MAX_AMOUNT_DECIMAL_PLACES`, etc. |

Удалена директория `wallet/errors/` (перенесена в `common/errors/`).

### 1.4 Seed-данные

Создан скрипт `src/database/seed.ts`:
- 4 пользователя (Alice, Bob, Carol, Dave)
- 6 кошельков (RUB, USD, BTC)
- 12 транзакций (TOPUP + CHARGE с реалистичными данными)

Включает крипто-сценарий: Bob имеет BTC-кошелёк с 0.005 BTC и charge на 0.0005 BTC.

### 1.5 Локальное развёртывание

- Docker Compose: PostgreSQL 16 на порту 5433 (5432 был занят)
- Миграция: `0000_init.sql` — 3 таблицы, 2 индекса, CHECK constraint
- Seed: 20 записей (4 users + 6 wallets + 12 transactions)
- Сервис: NestJS на порту 3000

**Проверены все сценарии через curl:**
- Health check → OK
- Topup (RUB, BTC) → 201 Created
- Idempotent replay → 200 OK
- Charge → 201 Created
- Insufficient funds → 422
- Daily limit exceeded → 422
- Idempotency key conflict → 409

### 1.6 Unit-тесты

32 теста в 2 файлах:

**`wallet.service.spec.ts`** (20 тестов):
- Topup: new wallet, existing wallet, idempotent replay, conflict, user not found, currency normalization
- Charge: success, insufficient funds, limit exceeded, wallet not found, idempotent replay, user not found
- getBalance: with transactions, without, not found, currency normalization
- Crypto: small BTC amounts

**`helpers.spec.ts`** (12 тестов):
- `normalizeCurrency`, `isUniqueViolation`, `numberToDecimal`, `decimalToNumber`, `decimalEquals`, `decimalGte`, `formatAmount`

### 1.7 Архитектурная документация

Создан `wallet/ARCHITECTURE.md` с подробным описанием:
- Стек технологий
- Layered architecture (Controller → Service → Repository → DB)
- Схема БД с ER-диаграммой
- 6 ключевых design decisions с обоснованиями:
  1. Идемпотентность
  2. Дневные лимиты
  3. Stateless
  4. Валидация
  5. Консистентность данных
  6. Защита от race conditions

## 2. Self-Review: исправленные проблемы

| # | Проблема | Исправление |
|---|----------|-------------|
| 1 | `isCheckViolation` — экспортирована, но нигде не используется | Удалена из helpers и тестов |
| 2 | `Logger` в `WalletRepository` — объявлен, но не используется | Удалён |
| 3 | `version: '3.8'` в docker-compose.yml — устарел, Docker предупреждал | Удалён |

## 3. Структура изменений

```
wallet/
├── ARCHITECTURE.md                          # NEW — архитектурная документация
├── docker-compose.yml                       # MODIFIED — порт 5433, убран version
├── jest.config.ts                           # NEW — конфигурация Jest
├── .env / .env.example                      # MODIFIED — DAILY_CHARGE_LIMIT, порт 5433
├── package.json                             # MODIFIED — test/seed скрипты, dev-зависимости
└── src/
    ├── common/
    │   ├── constants/index.ts               # NEW
    │   ├── enums/index.ts                   # NEW
    │   ├── errors/wallet.errors.ts          # MOVED + UserNotFoundError
    │   ├── helpers/index.ts                 # NEW
    │   ├── types/index.ts                   # NEW
    │   └── __tests__/helpers.spec.ts        # NEW
    ├── config/app.config.ts                 # MODIFIED — string limit
    ├── database/
    │   ├── schema.ts                        # MODIFIED — users table, numeric(20,10)
    │   ├── migrations/0000_init.sql         # MODIFIED — updated DDL
    │   └── seed.ts                          # NEW
    ├── wallet/
    │   ├── wallet.controller.ts             # MODIFIED — imports
    │   ├── wallet.service.ts                # MODIFIED — numeric, user check
    │   ├── wallet.repository.ts             # MODIFIED — numeric, SQL arithmetic
    │   ├── dto/topup.dto.ts                 # MODIFIED — @IsUUID, maxDecimalPlaces:10
    │   ├── dto/charge.dto.ts                # MODIFIED — same
    │   ├── dto/balance-query.dto.ts         # MODIFIED — @IsUUID
    │   ├── __tests__/wallet.service.spec.ts # NEW
    │   └── errors/                          # DELETED (moved to common/)
    └── main.ts, app.module.ts               # unchanged
```
