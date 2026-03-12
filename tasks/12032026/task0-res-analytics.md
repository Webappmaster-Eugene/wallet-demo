# Аналитика: Сервис Wallet — идемпотентность, лимиты, консистентность

**Сервис**: wallet (новый, с нуля)
**Стек**: NestJS, TypeScript, PostgreSQL, Drizzle ORM
**Дата**: 2026-03-12

---

## 1. Суть задачи

Спроектировать и реализовать stateless HTTP-сервис кошелька с тремя эндпоинтами:
- `POST /topup` — пополнение баланса
- `POST /charge` — списание с баланса
- `GET /balance` — текущий баланс + история операций

Ключевые инженерные вызовы:
1. **Идемпотентность** — повторный запрос с тем же `idempotencyKey` не должен дублировать операцию
2. **Лимиты** — дневной лимит списаний на пользователя (например, 10 000 RUB/сутки)
3. **Консистентность** — баланс не может уйти в минус, данные не расходятся при конкурентных запросах
4. **Отсутствие race conditions** — через блокировки и транзакции

---

## 2. Схема базы данных

### 2.1 Таблицы

#### `wallets`
Хранит текущий баланс пользователя по валюте.

| Колонка    | Тип                        | Описание                          |
|------------|----------------------------|-----------------------------------|
| id         | uuid PK DEFAULT gen_random_uuid() | Идентификатор кошелька     |
| user_id    | varchar(255) NOT NULL      | Идентификатор пользователя        |
| currency   | varchar(10) NOT NULL       | Код валюты (RUB, USD и т.д.)     |
| balance    | bigint NOT NULL DEFAULT 0  | Баланс в минорных единицах (копейки) |
| created_at | timestamptz DEFAULT now()  | Дата создания                     |
| updated_at | timestamptz DEFAULT now()  | Дата последнего обновления        |

**Constraint**: `UNIQUE (user_id, currency)` — один кошелёк на пользователя на валюту.
**Constraint**: `CHECK (balance >= 0)` — баланс не может быть отрицательным (защита на уровне БД).

> **Почему `bigint` вместо `numeric`/`decimal`?**
> Хранение в минорных единицах (копейки/центы) позволяет использовать целочисленную арифметику — нет проблем с округлением, быстрее операции, проще сравнения. 1 рубль = 100 копеек. `amount` в API принимается как число с дробной частью, конвертируется на входе.
> **Альтернатива**: `numeric(18,2)` — проще на уровне API (не нужна конвертация), но медленнее и есть нюансы с округлением. Для MVP допустимо, но `bigint` надёжнее для финансовых данных.

#### `transactions`
Лог всех операций (append-only).

| Колонка         | Тип                        | Описание                             |
|-----------------|----------------------------|--------------------------------------|
| id              | uuid PK DEFAULT gen_random_uuid() | ID транзакции                 |
| wallet_id       | uuid NOT NULL FK → wallets.id | Кошелёк                          |
| user_id         | varchar(255) NOT NULL      | Дублируем для быстрых выборок        |
| type            | varchar(20) NOT NULL       | `TOPUP` или `CHARGE`                |
| amount          | bigint NOT NULL            | Сумма операции (всегда > 0)         |
| currency        | varchar(10) NOT NULL       | Валюта                               |
| idempotency_key | varchar(255) NOT NULL      | Ключ идемпотентности                 |
| reason          | varchar(500)               | Причина (для CHARGE)                 |
| balance_before  | bigint NOT NULL            | Баланс до операции                   |
| balance_after   | bigint NOT NULL            | Баланс после операции                |
| created_at      | timestamptz DEFAULT now()  | Время создания                       |

**Constraint**: `UNIQUE (idempotency_key)` — глобальная уникальность ключа идемпотентности.

> **Почему `balance_before` / `balance_after`?**
> Это создаёт аудитный след — можно верифицировать корректность цепочки операций и быстро найти расхождения без пересчёта всех транзакций.

### 2.2 VIEW для дневных лимитов

```sql
CREATE VIEW daily_charges AS
SELECT
    user_id,
    currency,
    DATE(created_at AT TIME ZONE 'UTC') AS charge_date,
    COALESCE(SUM(amount), 0) AS total_charged
FROM transactions
WHERE type = 'CHARGE'
GROUP BY user_id, currency, DATE(created_at AT TIME ZONE 'UTC');
```

**Почему VIEW, а не материализованное представление?**
- VIEW вычисляется на лету → всегда актуальные данные, нет проблем с протухшим кэшем
- Для проверки лимита мы делаем `SELECT ... WHERE user_id = ? AND currency = ? AND charge_date = CURRENT_DATE` — это один фильтрованный запрос, а не полный скан
- При росте нагрузки можно добавить индекс на `transactions(user_id, currency, created_at)` для покрытия этого запроса (covering index)

**Альтернатива — отдельная таблица-счётчик `daily_limits`:**

| Плюсы | Минусы |
|-------|--------|
| O(1) чтение лимита | Нужно атомарно инкрементировать при каждом charge |
| Проще при огромных объёмах транзакций | Дополнительная таблица, дополнительная логика сброса в полночь |
| | Риск рассинхрона между transactions и daily_limits |

**Рекомендация**: начать с VIEW + индекс. При >100K транзакций в день на пользователя (что маловероятно) — переходить на счётчик.

### 2.3 Индексы

```sql
-- Покрывающий индекс для проверки дневного лимита
CREATE INDEX idx_transactions_daily_charges
ON transactions (user_id, currency, created_at)
WHERE type = 'CHARGE';

-- Для выборки последних операций в GET /balance
CREATE INDEX idx_transactions_user_created
ON transactions (user_id, created_at DESC);

-- Поиск по idempotency_key (unique constraint уже создаёт индекс)
```

---

## 3. Идемпотентность — детальный разбор

### 3.1 Проблема

Клиент отправляет `POST /topup` с `idempotencyKey = "abc123"`. Запрос выполнен, но клиент не получил ответ (таймаут, обрыв сети). Клиент повторяет запрос. Без идемпотентности — баланс увеличится дважды.

### 3.2 Решение: дедупликация через UNIQUE constraint на `idempotency_key`

Алгоритм (внутри одной транзакции):

```
BEGIN;

1. SELECT * FROM transactions WHERE idempotency_key = :key;
   → Если найдена запись — RETURN сохранённый результат (balance_after). COMMIT.

2. SELECT * FROM wallets WHERE user_id = :userId AND currency = :currency FOR UPDATE;
   → Блокируем строку кошелька (pessimistic lock)
   → Если кошелька нет — INSERT (для topup) или ошибка (для charge)

3. Проверки бизнес-логики (баланс >= amount для charge, лимит для charge)

4. UPDATE wallets SET balance = balance +/- :amount, updated_at = now();

5. INSERT INTO transactions (...) VALUES (...);
   → Если UNIQUE violation на idempotency_key (race condition: два параллельных запроса)
     → ROLLBACK, затем SELECT результат по idempotency_key и RETURN

COMMIT;
```

### 3.3 Почему не отдельная таблица `idempotency_keys`?

Часто в туториалах рекомендуют отдельную таблицу с ключами и сохранёнными ответами. В нашем случае это **избыточно**:
- `transactions` уже содержит ключ и все данные для воспроизведения ответа
- Одна таблица вместо двух = меньше джойнов, проще логика, меньше точек отказа
- `balance_after` в транзакции — это и есть «сохранённый результат»

### 3.4 Время жизни idempotency_key

Ключ живёт вечно в таблице `transactions`. Это нормально — транзакции и так хранятся как лог. Если в будущем нужна ротация старых записей, можно архивировать записи старше N дней в отдельную таблицу, а unique constraint оставить только на «свежих» записях через partitioning.

### 3.5 Что происходит при повторном запросе с тем же ключом, но ДРУГИМИ параметрами?

Это важный edge case. Варианты:

| Подход | Описание |
|--------|----------|
| **A. Игнорировать параметры, вернуть старый результат** | Простой, но опасный — клиент может не заметить, что его "новый" запрос не выполнен |
| **B. Сравнить параметры, вернуть ошибку при расхождении** | Безопаснее — клиент узнает о конфликте |
| **C. Считать ключ "одноразовым", не проверять параметры** | Stripe-подход: ключ привязан к конкретному запросу |

**Рекомендация**: вариант **B** — при обнаружении `idempotency_key` проверяем совпадение `user_id`, `amount`, `currency`, `type`. При расхождении → ошибка `IDEMPOTENCY_KEY_CONFLICT (409 Conflict)`. Это самый безопасный вариант для финансового сервиса.

---

## 4. Защита от race conditions — детальный разбор

### 4.1 Проблема

Два параллельных запроса на один кошелёк:
- Запрос A: charge 5000 (баланс = 8000)
- Запрос B: charge 5000 (баланс = 8000)
- Оба читают баланс 8000, оба считают, что хватает → оба списывают → баланс = -2000

### 4.2 Решение: `SELECT ... FOR UPDATE`

```sql
SELECT * FROM wallets
WHERE user_id = :userId AND currency = :currency
FOR UPDATE;
```

`FOR UPDATE` устанавливает **row-level exclusive lock** на строку кошелька. Второй запрос будет ждать, пока первый завершит транзакцию (COMMIT/ROLLBACK). После этого второй запрос прочитает актуальный баланс (уже после списания первым запросом) и корректно откажет при нехватке средств.

### 4.3 Почему не оптимистичная блокировка (version/updated_at)?

| Критерий | Pessimistic (FOR UPDATE) | Optimistic (version check) |
|----------|--------------------------|---------------------------|
| Конкурентность | Второй запрос ждёт | Второй запрос откатывается, нужен retry |
| Сложность | Проще — один SELECT FOR UPDATE | Сложнее — нужен retry loop с backoff |
| Для финансов | Предпочтительнее — гарантия | Рискованнее — retry может не помочь при высокой конкуренции |
| Deadlocks | Возможны при неправильном порядке блокировок | Нет deadlocks |

**Рекомендация**: `FOR UPDATE` — для финансового сервиса надёжность важнее throughput. Deadlocks исключены, т.к. мы всегда блокируем ровно одну строку в одной таблице.

### 4.4 Дополнительная защита: CHECK constraint

```sql
ALTER TABLE wallets ADD CONSTRAINT balance_non_negative CHECK (balance >= 0);
```

Даже если логика приложения ошибётся — БД не позволит балансу уйти в минус. Это **последний рубеж обороны**.

---

## 5. Проверка дневного лимита

### 5.1 Алгоритм (внутри транзакции charge)

```sql
-- После SELECT ... FOR UPDATE на wallets:
SELECT COALESCE(SUM(amount), 0) AS today_total
FROM transactions
WHERE user_id = :userId
  AND currency = :currency
  AND type = 'CHARGE'
  AND created_at >= DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC')
  AND created_at < DATE_TRUNC('day', NOW() AT TIME ZONE 'UTC') + INTERVAL '1 day';
```

Если `today_total + new_amount > DAILY_LIMIT` → ошибка `LIMIT_EXCEEDED`.

### 5.2 Важно: проверка лимита внутри транзакции

Проверка лимита ОБЯЗАНА быть внутри той же транзакции, что и `FOR UPDATE` на кошельке. Иначе возможен race condition:
- Запрос A проверяет лимит: 9000/10000, ок, осталось 1000
- Запрос B проверяет лимит: 9000/10000, ок, осталось 1000
- Оба списывают по 1000 → итого 11000, лимит превышен

`FOR UPDATE` на строке кошелька сериализует все операции по одному кошельку → лимит всегда проверяется на актуальных данных.

### 5.3 Конфигурация лимитов

Дневной лимит стоит вынести в конфигурацию (environment variable или таблица `wallet_limits`). На первом этапе — env variable `DAILY_CHARGE_LIMIT_MINOR_UNITS=1000000` (10 000 рублей = 1 000 000 копеек).

В будущем, если лимиты станут индивидуальными (разные лимиты для разных пользователей) — таблица `wallet_limits(user_id, currency, daily_limit)`.

---

## 6. Архитектура сервиса (NestJS)

### 6.1 Структура модулей

```
src/
├── app.module.ts
├── main.ts
├── config/
│   ├── app.config.ts          # Конфигурация приложения (порт, лимиты)
│   └── database.config.ts     # Конфигурация PostgreSQL
├── database/
│   ├── schema.ts              # Drizzle-схема (wallets, transactions)
│   ├── migrations/            # Drizzle-миграции
│   └── database.module.ts     # Drizzle провайдер
├── wallet/
│   ├── wallet.module.ts
│   ├── wallet.controller.ts   # HTTP-эндпоинты
│   ├── wallet.service.ts      # Бизнес-логика
│   ├── wallet.repository.ts   # Работа с БД через Drizzle
│   ├── dto/
│   │   ├── topup.dto.ts       # Валидация POST /topup
│   │   ├── charge.dto.ts      # Валидация POST /charge
│   │   └── balance-query.dto.ts # Валидация GET /balance
│   └── errors/
│       └── wallet.errors.ts   # Доменные ошибки
└── common/
    ├── filters/
    │   └── http-exception.filter.ts  # Единый формат ошибок
    └── pipes/
        └── validation.pipe.ts  # Global validation pipe
```

### 6.2 Слой ответственности

- **Controller**: валидация DTO (через `class-validator`), маршрутизация, HTTP-коды
- **Service**: бизнес-логика (идемпотентность, лимиты, баланс-проверки). НЕ знает о HTTP
- **Repository**: SQL-запросы через Drizzle, транзакции. НЕ знает о бизнес-правилах

### 6.3 Транзакции

Drizzle ORM поддерживает транзакции:

```typescript
await db.transaction(async (tx) => {
  // SELECT ... FOR UPDATE
  // Проверки
  // UPDATE wallets
  // INSERT INTO transactions
});
```

Вся логика одной операции (topup/charge) выполняется в рамках одной транзакции.

---

## 7. Валидация входных данных

### 7.1 DTO с class-validator

```typescript
class TopupDto {
  @IsString() @IsNotEmpty()
  userId: string;

  @IsNumber() @IsPositive()
  amount: number;       // > 0, дробное число (рубли)

  @IsString() @IsNotEmpty() @MaxLength(10)
  currency: string;

  @IsString() @IsNotEmpty() @MaxLength(255)
  idempotencyKey: string;
}
```

### 7.2 Конвертация amount

API принимает `amount` в основных единицах (рубли): `{ amount: 100.50 }`.
Внутри сервиса конвертируем в минорные единицы: `Math.round(amount * 100)` → `10050` копеек.

> **Важно**: `Math.round` нужен для защиты от floating-point артефактов (`100.10 * 100 = 10009.999...`).
> **Альтернатива**: принимать amount уже в минорных единицах (integer). Это безопаснее, но менее удобно для клиента. Решение зависит от контракта с фронтендом.

---

## 8. Формат ответов и ошибок

### 8.1 Успешные ответы

**POST /topup** → `201 Created`
```json
{
  "transactionId": "uuid",
  "userId": "user123",
  "type": "TOPUP",
  "amount": 100.50,
  "currency": "RUB",
  "balanceBefore": 500.00,
  "balanceAfter": 600.50,
  "idempotencyKey": "key-abc",
  "createdAt": "2026-03-12T10:00:00Z"
}
```

**POST /charge** → `201 Created` (аналогично, с `reason`)

**GET /balance** → `200 OK`
```json
{
  "userId": "user123",
  "currency": "RUB",
  "balance": 600.50,
  "transactions": [
    { "id": "uuid", "type": "TOPUP", "amount": 100.50, "createdAt": "..." },
    ...
  ]
}
```

### 8.2 Ошибки

| Код | Ошибка | Когда |
|-----|--------|-------|
| 400 | VALIDATION_ERROR | Невалидные параметры (amount <= 0, пустой userId и т.д.) |
| 404 | WALLET_NOT_FOUND | GET /balance для несуществующего пользователя |
| 409 | IDEMPOTENCY_KEY_CONFLICT | Повтор ключа с другими параметрами |
| 422 | INSUFFICIENT_FUNDS | Недостаточно средств для charge |
| 422 | LIMIT_EXCEEDED | Превышен дневной лимит списаний |

Формат ошибки:
```json
{
  "error": {
    "code": "INSUFFICIENT_FUNDS",
    "message": "Insufficient funds. Available: 500.00 RUB, requested: 1000.00 RUB"
  }
}
```

---

## 9. Полный flow операции charge (самый сложный сценарий)

```
Client → POST /charge { userId, amount, currency, idempotencyKey, reason }
         │
         ▼
    Controller: валидация DTO
         │
         ▼
    Service.charge()
         │
         ▼
    BEGIN TRANSACTION
         │
         ├─ 1. SELECT * FROM transactions WHERE idempotency_key = :key
         │     ├─ Найдена → сравнить параметры
         │     │    ├─ Совпадают → RETURN сохранённый результат (200 OK, не 201)
         │     │    └─ Не совпадают → THROW IDEMPOTENCY_KEY_CONFLICT (409)
         │     └─ Не найдена → продолжить
         │
         ├─ 2. SELECT * FROM wallets WHERE user_id AND currency FOR UPDATE
         │     └─ Не найден → THROW WALLET_NOT_FOUND (404)
         │
         ├─ 3. Проверка баланса: wallet.balance >= amountMinor?
         │     └─ Нет → THROW INSUFFICIENT_FUNDS (422)
         │
         ├─ 4. Проверка лимита: SUM(charges today) + amount <= DAILY_LIMIT?
         │     └─ Нет → THROW LIMIT_EXCEEDED (422)
         │
         ├─ 5. UPDATE wallets SET balance = balance - :amount
         │
         ├─ 6. INSERT INTO transactions (...)
         │
    COMMIT
         │
         ▼
    RETURN TransactionResponse (201 Created)
```

> **Замечание о статус-кодах при идемпотентности**: при повторном запросе с тем же ключом возвращаем `200 OK` (не `201 Created`), чтобы клиент мог различить «новая операция» и «повтор».

---

## 10. Edge cases и нюансы

### 10.1 Автоматическое создание кошелька при topup

При первом `POST /topup` для нового пользователя кошелёк ещё не существует. Два варианта:

| Подход | Плюсы | Минусы |
|--------|-------|--------|
| **A. Auto-create при topup** | Удобно для клиента, не нужен отдельный endpoint | Нужен `INSERT ... ON CONFLICT DO NOTHING` + повторный SELECT FOR UPDATE |
| **B. Отдельный POST /wallet** | Явное создание, чистый контракт | Лишний endpoint, лишний шаг для клиента |

**Рекомендация**: вариант **A** — при topup, если кошелька нет, создаём автоматически. Для charge — кошелёк должен существовать (иначе 404). Это интуитивное поведение: нельзя списать с несуществующего кошелька, но можно пополнить «новый».

### 10.2 Мультивалютность

Один пользователь может иметь несколько кошельков в разных валютах. `GET /balance?userId=...` без указания `currency` может:
- Вернуть все кошельки → проще для клиента
- Требовать `currency` → строже, но менее удобно

**Рекомендация**: вернуть баланс по всем валютам, если `currency` не указан. Добавить опциональный query-параметр `currency` для фильтрации.

### 10.3 Таймзона для дневных лимитов

«Сутки» для лимита — это UTC-сутки. Это важно задокументировать. При необходимости можно сделать настраиваемым (таймзона пользователя), но для MVP UTC — самый простой и предсказуемый вариант.

### 10.4 Большие числа и переполнение

`bigint` в PostgreSQL — до 9.2 × 10^18. В копейках это 9.2 × 10^16 рублей — достаточно для любых разумных сценариев. На стороне TypeScript `bigint` маппится как `string` в Drizzle (из-за ограничений JSON). Нужна конвертация при сериализации ответа.

### 10.5 Что если charge и topup приходят одновременно на один кошелёк?

`FOR UPDATE` сериализует все операции по одной строке `wallets`. Порядок определяется тем, кто первый получит блокировку. Это корректное поведение — оба запроса выполнятся последовательно, каждый увидит актуальный баланс.

---

## 11. Варианты реализации идемпотентности — сравнение

### Вариант 1: UNIQUE constraint на idempotency_key в transactions (рекомендуемый)

**Механизм**: `idempotency_key` как уникальное поле в `transactions`. Перед выполнением операции — SELECT по ключу. Если найден — возвращаем сохранённый результат.

| Плюсы | Минусы |
|-------|--------|
| Минимум таблиц — нет дублирования | Ключ живёт вечно (можно решить через partitioning) |
| Атомарность — INSERT транзакции и проверка ключа в одной таблице | SELECT по ключу на большой таблице (решается индексом) |
| Простая логика | |

### Вариант 2: Отдельная таблица `idempotency_store`

**Механизм**: отдельная таблица `(key, request_hash, response_body, created_at)`. Проверка и запись в store в рамках транзакции.

| Плюсы | Минусы |
|-------|--------|
| Универсально для любых endpoint'ов | Лишняя таблица, лишний INSERT |
| Можно хранить полный response body | Больше точек отказа |
| Легко настроить TTL (DELETE WHERE created_at < ...) | Нужно синхронизировать store и transactions |

### Вариант 3: Middleware-уровень (Redis)

**Механизм**: перед обработкой запроса — проверка ключа в Redis. Если есть — возвращаем кэшированный ответ.

| Плюсы | Минусы |
|-------|--------|
| Быстро (in-memory) | Новая зависимость (Redis) |
| Не трогаем БД при повторах | Redis может потерять данные (не durable по умолчанию) |
| | Два источника правды — Redis и PostgreSQL |
| | Для финансов неприемлемо без дополнительных гарантий |

**Итоговая рекомендация**: Вариант 1. Для финансового сервиса источник правды — PostgreSQL. Одна таблица `transactions` с UNIQUE constraint — минимум сложности, максимум надёжности.

---

## 12. Нефункциональные рекомендации

### 12.1 Логирование

Каждая операция должна логироваться с:
- `transactionId`, `userId`, `idempotencyKey`, `type`, `amount`
- При ошибке: код ошибки, причина отказа
- При идемпотентном повторе: пометка `idempotent_replay: true`

### 12.2 Health check

`GET /health` — проверка подключения к PostgreSQL. Нужен для k8s liveness/readiness probes.

### 12.3 Graceful shutdown

NestJS поддерживает `enableShutdownHooks()`. При получении SIGTERM:
1. Перестать принимать новые запросы
2. Дождаться завершения текущих транзакций
3. Закрыть пул соединений с БД

### 12.4 Connection pooling

Drizzle + `pg` (node-postgres): настроить пул через `Pool` с разумными лимитами (`max: 20` для старта). Мониторить `pool.waitingCount` — если растёт, увеличивать пул или масштабировать инстансы.

---

## 13. Резюме рекомендаций

| Аспект | Решение |
|--------|---------|
| Хранение сумм | `bigint` в минорных единицах (копейки) |
| Идемпотентность | UNIQUE constraint на `idempotency_key` в `transactions` |
| Защита от race conditions | `SELECT ... FOR UPDATE` на строке кошелька |
| Защита от отрицательного баланса | `CHECK (balance >= 0)` + проверка в коде |
| Дневные лимиты | VIEW `daily_charges` + проверка внутри транзакции |
| Автосоздание кошелька | При topup — да, при charge — нет (404) |
| Конфликт idempotency_key | Проверка параметров → 409 при расхождении |
| HTTP-коды при повторе | 200 (не 201) для идемпотентных повторов |
| Валюта | Мультивалютность через `(user_id, currency)` |
| Таймзона лимитов | UTC |
