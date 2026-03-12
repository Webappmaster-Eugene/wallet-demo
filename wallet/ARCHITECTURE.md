# Wallet Service — Architecture Document

## 1. Overview

Wallet Service — stateless HTTP-сервис управления финансовыми кошельками пользователей с поддержкой мультивалютности (включая криптовалюты), идемпотентности операций и дневных лимитов.

## 2. Technology Stack

| Компонент | Технология | Версия | Назначение |
|-----------|------------|--------|------------|
| Runtime | Node.js | 20+ | JavaScript-рантайм |
| Framework | NestJS | 10.x | HTTP-фреймворк с DI, модулями, pipes, filters |
| Language | TypeScript | 5.x | Type safety, strict mode |
| ORM | Drizzle ORM | 0.36+ | Type-safe SQL, миграции, транзакции |
| Database | PostgreSQL | 16 | ACID-транзакции, numeric precision, row-level locks |
| Validation | class-validator | 0.14+ | DTO-валидация декораторами |
| Testing | Jest + ts-jest | 29+ | Unit-тесты с моками |
| Infrastructure | Docker Compose | — | Локальное развёртывание PostgreSQL |

## 3. Application Architecture

### 3.1 Layered Architecture

```
┌──────────────────────────────────────────────────────┐
│                   HTTP Client                         │
└───────────────────────┬──────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────────┐
│  Controller Layer (wallet.controller.ts)              │
│  - DTO validation (class-validator + ValidationPipe)  │
│  - HTTP routing, status codes (200/201/4xx)           │
│  - No business logic                                  │
└───────────────────────┬──────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────────┐
│  Service Layer (wallet.service.ts)                    │
│  - Business logic (idempotency, limits, balance)      │
│  - Transaction orchestration                          │
│  - Error mapping to domain errors                     │
│  - NOT aware of HTTP                                  │
└───────────────────────┬──────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────────┐
│  Repository Layer (wallet.repository.ts)              │
│  - SQL queries via Drizzle ORM                        │
│  - FOR UPDATE locking                                 │
│  - SQL arithmetic for precise numeric operations      │
│  - NOT aware of business rules                        │
└───────────────────────┬──────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────────┐
│  PostgreSQL (numeric(20,10), CHECK constraints)       │
└──────────────────────────────────────────────────────┘
```

### 3.2 Module Structure

```
src/
├── common/
│   ├── constants/index.ts     — Application-wide constants
│   ├── enums/index.ts         — TransactionType enum
│   ├── errors/wallet.errors.ts — Domain HTTP exceptions
│   ├── filters/               — Global exception filter
│   ├── helpers/index.ts       — Pure utility functions
│   └── types/index.ts         — Shared TypeScript interfaces
├── config/
│   └── app.config.ts          — Environment-based configuration
├── database/
│   ├── schema.ts              — Drizzle schema (users, wallets, transactions)
│   ├── database.module.ts     — Global Drizzle + Pool provider
│   ├── seed.ts                — Test data seeder
│   └── migrations/            — SQL migration files
├── wallet/
│   ├── wallet.module.ts       — NestJS module wiring
│   ├── wallet.controller.ts   — HTTP endpoints
│   ├── wallet.service.ts      — Business logic
│   ├── wallet.repository.ts   — Database operations
│   ├── dto/                   — Request validation DTOs
│   └── __tests__/             — Unit tests
├── app.module.ts
└── main.ts
```

## 4. Database Schema

### 4.1 Entity Relationship

```
┌──────────────┐       ┌──────────────┐       ┌──────────────────┐
│    users     │       │   wallets    │       │  transactions    │
├──────────────┤       ├──────────────┤       ├──────────────────┤
│ id (PK, UUID)│◄──────│ user_id (FK) │       │ id (PK, UUID)    │
│ email (UQ)   │       │ id (PK, UUID)│◄──────│ wallet_id (FK)   │
│ name         │       │ currency     │       │ user_id (FK)     │
│ created_at   │       │ balance      │       │ type             │
└──────────────┘       │ created_at   │       │ amount           │
                       │ updated_at   │       │ currency         │
                       └──────────────┘       │ idempotency_key  │
                       UQ(user_id, currency)  │ reason           │
                       CHECK(balance >= 0)    │ balance_before   │
                                              │ balance_after    │
                                              │ created_at       │
                                              └──────────────────┘
                                              UQ(idempotency_key)
```

### 4.2 Amount Storage: numeric(20,10)

Все суммы (balance, amount, balance_before, balance_after) хранятся как `NUMERIC(20,10)`:
- **20 значащих цифр** — до 10 000 000 000 (10 млрд) с 10 десятичными знаками
- **10 знаков после точки** — достаточно для криптовалют (BTC имеет 8 знаков — satoshi)
- PostgreSQL `NUMERIC` — точная арифметика без потерь (в отличие от float)

В TypeScript: Drizzle возвращает `string`. Вся критическая арифметика (сложение/вычитание баланса, проверка лимита) выполняется в SQL через `::numeric` кастинг.

### 4.3 Indexes

| Индекс | Тип | Назначение |
|--------|-----|------------|
| `uq_wallets_user_currency` | UNIQUE | Один кошелёк на пользователя на валюту |
| `uq_transactions_idempotency_key` | UNIQUE | Гарантия идемпотентности |
| `idx_transactions_daily_charges` | PARTIAL (type='CHARGE') | Быстрый подсчёт дневных списаний |
| `idx_transactions_user_created` | B-Tree (DESC) | Быстрая выборка последних операций |
| `uq_users_email` | UNIQUE | Уникальность email пользователя |

## 5. API Endpoints

| Endpoint | Method | Описание | Коды ответа |
|----------|--------|----------|-------------|
| `/topup` | POST | Пополнение баланса | 201, 200 (replay), 400, 404, 409 |
| `/charge` | POST | Списание с баланса | 201, 200 (replay), 400, 404, 409, 422 |
| `/balance` | GET | Баланс + история | 200, 400, 404 |
| `/health` | GET | Health check | 200 |

## 6. Key Design Decisions

### 6.1 Idempotency (идемпотентность)

**Проблема**: Клиент отправляет POST /topup. Запрос выполнен, но ответ потерян (таймаут, обрыв сети). Клиент повторяет запрос — без защиты баланс увеличится дважды.

**Решение**: Каждый мутирующий запрос содержит `idempotencyKey`. Ключ хранится как `UNIQUE` поле в таблице `transactions`.

**Алгоритм** (внутри одной DB-транзакции):

```
1. SELECT * FROM transactions WHERE idempotency_key = :key
   → Найдена:
     a. Параметры совпадают → возвращаем сохранённый результат (HTTP 200)
     b. Параметры различаются → ошибка IDEMPOTENCY_KEY_CONFLICT (HTTP 409)
   → Не найдена → продолжаем

2. [Бизнес-логика: проверки, UPDATE, INSERT]

3. INSERT INTO transactions — если UNIQUE violation (race condition) →
   → Откат транзакции, повторное чтение выигравшей записи, возврат результата
```

**Почему не отдельная таблица `idempotency_store`?**
Таблица `transactions` уже содержит ключ и все данные для воспроизведения ответа. Одна таблица = меньше точек отказа.

**Race condition handling**: Два запроса с одним ключом для РАЗНЫХ кошельков не сериализуются через `FOR UPDATE`. Один из INSERT упадёт с unique violation (23505). Сервис ловит эту ошибку, перечитывает выигравшую запись и возвращает её.

### 6.2 Daily Limits (дневные лимиты)

**Проблема**: Ограничить суммарные списания пользователя до N единиц валюты в сутки (UTC).

**Решение**: Проверка выполняется **полностью в SQL** внутри транзакции:

```sql
SELECT
  COALESCE(SUM(amount), 0) AS total,
  COALESCE(SUM(amount), 0) + :newAmount::numeric > :limit::numeric AS exceeded
FROM transactions
WHERE user_id = :userId
  AND currency = :currency
  AND type = 'CHARGE'
  AND created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC')
  AND created_at < DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 day';
```

**Почему в SQL?** Суммы хранятся как `numeric(20,10)`. JavaScript `Number` имеет ограниченную точность (~15 значащих цифр). Сравнение в SQL использует точную арифметику PostgreSQL.

**Почему внутри транзакции с FOR UPDATE?** Без блокировки возможен race condition: два параллельных запроса оба видят 9000/10000 и оба списывают по 1000 → итого 11000.

### 6.3 Stateless Design

Сервис не хранит состояние в памяти:
- Конфигурация загружается из env-переменных при старте
- Все данные — в PostgreSQL
- Можно запустить N инстансов за балансировщиком

### 6.4 Input Validation (валидация параметров)

Два уровня валидации:

1. **DTO-уровень** (class-validator): тип, формат, длина, знак
   - `@IsUUID()` для userId — гарантирует валидный UUID
   - `@IsPositive()` + `@IsNumber({ maxDecimalPlaces: 10 })` для amount
   - `@MaxLength(255)` для idempotencyKey
   - `whitelist: true, forbidNonWhitelisted: true` — отклоняет лишние поля

2. **DB-уровень** (CHECK constraints): `CHECK (balance >= 0)` — последний рубеж обороны

### 6.5 Data Consistency (консистентность данных)

- Каждая операция (topup/charge) выполняется в **одной транзакции**
- `balance_before` / `balance_after` в каждой записи transactions создают **аудитный след**
- Баланс обновляется через **SQL арифметику** (`balance = balance + :amount::numeric`), а не через чтение-вычисление-запись
- `CHECK (balance >= 0)` — на уровне БД невозможно уйти в минус

### 6.6 Race Condition Prevention (отсутствие race conditions)

**Проблема**: Два параллельных запроса charge на один кошелёк. Оба читают баланс 8000, оба считают, что хватает → оба списывают 5000 → баланс = -2000.

**Решение**: `SELECT ... FOR UPDATE` на строке кошелька.

```sql
SELECT * FROM wallets
WHERE user_id = :userId AND currency = :currency
FOR UPDATE;
```

Это устанавливает **row-level exclusive lock**. Второй запрос ждёт завершения первого (COMMIT/ROLLBACK), затем читает актуальный баланс.

**Почему pessimistic locking (FOR UPDATE), а не optimistic (version check)?**
- Для финансов надёжность важнее throughput
- Не нужен retry loop — второй запрос просто ждёт
- Deadlocks исключены: мы всегда блокируем ровно одну строку в одной таблице

**Дополнительная защита**: `CHECK (balance >= 0)` constraint — даже если логика приложения ошибётся, БД не позволит балансу стать отрицательным.

## 7. Error Handling

Все доменные ошибки — наследники `HttpException`:

| Error | HTTP Code | Когда |
|-------|-----------|-------|
| `UserNotFoundError` | 404 | userId не существует в таблице users |
| `WalletNotFoundError` | 404 | Кошелёк не найден (charge/balance) |
| `InsufficientFundsError` | 422 | Баланс < запрошенной суммы |
| `LimitExceededError` | 422 | Дневной лимит превышен |
| `IdempotencyKeyConflictError` | 409 | Ключ использован с другими параметрами |
| `VALIDATION_ERROR` | 400 | Невалидный формат запроса |

`GlobalExceptionFilter` обеспечивает единый формат ответа:
```json
{ "error": { "code": "ERROR_CODE", "message": "Human-readable message" } }
```

## 8. Testing Strategy

**Unit tests** (33 теста):
- `WalletService`: topup, charge, getBalance — все сценарии
- Helpers: конвертация, сравнение, форматирование
- Моки: Repository замокан, все DB-операции изолированы

**Manual/Integration**: curl-запросы к реальному сервису с PostgreSQL.

## 9. Configuration

| Переменная | Описание | Default |
|------------|----------|---------|
| `PORT` | HTTP-порт | 3000 |
| `DATABASE_URL` | PostgreSQL connection string | — (обязательна) |
| `DAILY_CHARGE_LIMIT` | Дневной лимит списаний (decimal string) | 10000 |

## 10. Running Locally

```bash
# 1. Start PostgreSQL
docker compose up -d

# 2. Apply migration
cat src/database/migrations/0000_init.sql | docker exec -i wallet-postgres psql -U wallet -d wallet

# 3. Seed test data
DATABASE_URL=postgres://wallet:wallet_secret@localhost:5433/wallet npx ts-node src/database/seed.ts

# 4. Install deps & start
npm install
npm run start:dev

# 5. Run tests
npm test
```
