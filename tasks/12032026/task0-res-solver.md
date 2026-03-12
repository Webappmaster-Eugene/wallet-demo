# Отчёт: Реализация сервиса Wallet

**Дата**: 2026-03-12
**Стек**: NestJS, TypeScript, PostgreSQL, Drizzle ORM

---

## 1. Что реализовано

Полнофункциональный stateless HTTP-сервис кошелька с тремя бизнес-эндпоинтами и одним техническим:

| Endpoint | Метод | Описание |
|----------|-------|----------|
| `/topup` | POST | Пополнение баланса с идемпотентностью и auto-create кошелька |
| `/charge` | POST | Списание с проверкой баланса, дневного лимита и идемпотентности |
| `/balance` | GET | Текущий баланс + история последних N операций |
| `/health` | GET | Health check для k8s probes |

## 2. Структура проекта

```
wallet/
├── docker-compose.yml          # PostgreSQL 16
├── package.json
├── tsconfig.json
├── nest-cli.json
├── drizzle.config.ts
├── .env / .env.example
└── src/
    ├── main.ts                 # Bootstrap + ValidationPipe + GlobalExceptionFilter
    ├── app.module.ts
    ├── config/
    │   └── app.config.ts       # PORT, DAILY_CHARGE_LIMIT_MINOR_UNITS
    ├── database/
    │   ├── schema.ts           # Drizzle-схема: wallets, transactions
    │   ├── database.module.ts  # Global Drizzle + Pool провайдер
    │   └── migrations/
    │       └── 0000_init.sql   # SQL-миграция для инициализации
    ├── wallet/
    │   ├── wallet.module.ts
    │   ├── wallet.controller.ts
    │   ├── wallet.service.ts   # Бизнес-логика
    │   ├── wallet.repository.ts # SQL через Drizzle
    │   ├── dto/
    │   │   ├── topup.dto.ts
    │   │   ├── charge.dto.ts
    │   │   └── balance-query.dto.ts
    │   └── errors/
    │       └── wallet.errors.ts
    └── common/
        └── filters/
            └── http-exception.filter.ts
```

## 3. Ключевые архитектурные решения

### 3.1 Хранение сумм в минорных единицах (bigint)

Все суммы хранятся в копейках как `bigint`. Конвертация `rubles → kopecks` происходит на входе в сервис через `Math.round(amount * 100)`. Обратная конвертация — при сериализации ответа. Это исключает проблемы с floating-point арифметикой.

### 3.2 Идемпотентность через UNIQUE constraint

`idempotency_key` — уникальное поле в таблице `transactions`. Алгоритм:
1. Перед выполнением операции — SELECT по ключу
2. Если найден — сравнить параметры (userId, amount, currency, type)
   - Параметры совпадают → вернуть сохранённый результат (HTTP 200, не 201)
   - Расхождение → ошибка `IDEMPOTENCY_KEY_CONFLICT (409)`
3. Если не найден — выполнить операцию и INSERT

**Race condition handling**: если два параллельных запроса с одним ключом оба прошли SELECT (оба не нашли) — один из INSERT упадёт с unique violation. Это ловится в `handleUniqueViolationOrRethrow`: перечитываем выигравшую транзакцию вне сломанной транзакции и возвращаем её.

### 3.3 Защита от race conditions: SELECT ... FOR UPDATE

Каждая операция (topup/charge) начинается с `SELECT * FROM wallets ... FOR UPDATE`. Это ставит row-level exclusive lock на строку кошелька, сериализуя все конкурентные операции на одном кошельке.

Дополнительная защита — `CHECK (balance >= 0)` constraint на уровне БД.

### 3.4 Дневные лимиты

Проверка внутри транзакции (после FOR UPDATE):
```sql
SELECT COALESCE(SUM(amount), 0) FROM transactions
WHERE user_id = ? AND currency = ? AND type = 'CHARGE'
  AND created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC')
  AND created_at < DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 day'
```

Лимит конфигурируется через `DAILY_CHARGE_LIMIT_MINOR_UNITS` (по умолчанию 1 000 000 = 10 000 RUB).

### 3.5 Auto-create кошелька

При `POST /topup` — если кошелёк не найден, создаётся автоматически через `INSERT ... ON CONFLICT DO NOTHING` + re-SELECT FOR UPDATE. При `POST /charge` — кошелёк обязан существовать (404).

### 3.6 Currency нормализация

Все валюты нормализуются в uppercase (`rub → RUB`) для предотвращения дубликатов.

### 3.7 Graceful shutdown

- `enableShutdownHooks()` в NestJS
- `DatabaseModule.onApplicationShutdown()` корректно закрывает пул соединений с PostgreSQL

## 4. Self-Review: найденные и исправленные проблемы

| # | Проблема | Исправление |
|---|----------|-------------|
| 1 | Pool не закрывался при shutdown — `(db as any).__pool` хак | Выделен отдельный провайдер `PG_POOL`, инжектится в `DatabaseModule`, корректно закрывается в `onApplicationShutdown` |
| 2 | Нет нормализации currency — `"rub"` vs `"RUB"` | Добавлена `normalizeCurrency()`, вызывается в topup/charge/getBalance |
| 3 | Race condition на idempotency_key для разных кошельков — FOR UPDATE их не сериализует | Добавлен try/catch с `isUniqueViolation` и `handleUniqueViolationOrRethrow` |
| 4 | Отсутствовала SQL-миграция | Добавлена `0000_init.sql` с полной схемой и индексами |
| 5 | Пустой конструктор в DatabaseModule | Заменён на конструктор с `@Inject(PG_POOL)` |

## 5. Запуск

```bash
# 1. Поднять PostgreSQL
docker compose up -d

# 2. Применить миграцию (вручную или через drizzle-kit)
psql postgres://wallet:wallet_secret@localhost:5432/wallet -f src/database/migrations/0000_init.sql

# 3. Установить зависимости и запустить
npm install
npm run start:dev
```

## 6. Примеры запросов

```bash
# Пополнение
curl -X POST http://localhost:3000/topup \
  -H 'Content-Type: application/json' \
  -d '{"userId":"user1","amount":100.50,"currency":"RUB","idempotencyKey":"topup-001"}'

# Списание
curl -X POST http://localhost:3000/charge \
  -H 'Content-Type: application/json' \
  -d '{"userId":"user1","amount":50,"currency":"RUB","idempotencyKey":"charge-001","reason":"purchase"}'

# Баланс с последними 5 операциями
curl 'http://localhost:3000/balance?userId=user1&limit=5'

# Повторный запрос (идемпотентный) — вернёт 200, не 201
curl -X POST http://localhost:3000/topup \
  -H 'Content-Type: application/json' \
  -d '{"userId":"user1","amount":100.50,"currency":"RUB","idempotencyKey":"topup-001"}'
```

## 7. Коды ошибок

| HTTP | Код | Описание |
|------|-----|----------|
| 400 | VALIDATION_ERROR | Невалидные параметры |
| 404 | WALLET_NOT_FOUND | Кошелёк не найден (charge/balance) |
| 409 | IDEMPOTENCY_KEY_CONFLICT | Ключ использован с другими параметрами |
| 422 | INSUFFICIENT_FUNDS | Недостаточно средств |
| 422 | LIMIT_EXCEEDED | Превышен дневной лимит |
| 500 | INTERNAL_ERROR | Непредвиденная ошибка |
