# Отчёт: Anti-abuse, OWASP, интеграционные тесты, smoke-тесты, документация

**Дата**: 2026-03-12

---

## 1. Выполненные задачи

### 1.1 Anti-abuse защита

Реализованы следующие меры защиты от злоупотреблений:

| Мера | Реализация | Файл |
|------|-----------|------|
| Rate limiting | `@nestjs/throttler` — 100 req/60s per IP | `app.module.ts` |
| Max transaction amount | `@Max(1_000_000_000)` в DTO | `topup.dto.ts`, `charge.dto.ts` |
| Request body size limit | `1mb` limit через `app.useBodyParser` | `main.ts` |
| Daily charge limit | SQL-вычисление суммы charges за текущие сутки | `wallet.repository.ts` |
| Currency format validation | `@Matches(/^[A-Za-z]{3,10}$/)` — только буквы | `topup.dto.ts`, `charge.dto.ts` |
| Reason CRLF injection prevention | `@Matches(/^[^\r\n]*$/)` — запрет переносов строк | `charge.dto.ts` |

### 1.2 OWASP Hardening

| OWASP Item | Реализация |
|------------|-----------|
| Security headers | `helmet()` middleware — CSP, X-Frame-Options, HSTS, etc. |
| Information disclosure | `app.disable('x-powered-by')` |
| Input validation (Injection) | `class-validator` с `whitelist: true`, `forbidNonWhitelisted: true` |
| Error information leakage | `GlobalExceptionFilter` — никогда не отдаёт stack trace клиенту |
| CORS | Настраиваемый origin через `CORS_ORIGIN` env |
| Rate limiting (DoS) | `ThrottlerGuard` как глобальный guard |

**GlobalExceptionFilter** (`http-exception.filter.ts`) обрабатывает:
- `ThrottlerException` → 429 с `RATE_LIMIT_EXCEEDED`
- Domain errors (с `{error: {code, message}}`) → pass-through
- Validation errors (class-validator) → 400 с `VALIDATION_ERROR`
- Неизвестные ошибки → 500 с generic `INTERNAL_ERROR` (stack trace логируется, но не отдаётся)

### 1.3 Интеграционные тесты

Создан файл `test/app.integration.spec.ts` — **21 тест** против реальной PostgreSQL:

| Группа | Тесты | Описание |
|--------|-------|----------|
| Health | 1 | `GET /health` возвращает 200 |
| Validation | 5 | Отрицательная сумма, ноль, невалидный UUID, лишние поля, превышение MAX_AMOUNT |
| Topup | 5 | Создание кошелька, idempotent replay (200), conflict (409), повторный topup, несуществующий user (404) |
| Charge | 4 | Успешное списание, insufficient funds (422), несуществующий кошелёк (404), daily limit exceeded (422) |
| Balance | 4 | Баланс с транзакциями, limit=0, пользователь без кошельков (404), нормализация валюты |
| Crypto (BTC) | 2 | Topup с малым BTC-значением (0.00123), charge с высокой точностью (0.0001) |

**Конфигурация:**
- Отдельный `jest.integration.config.ts` с `rootDir: '.'` и `testRegex: 'test/.*\.spec\.ts$'`
- Запуск: `npm run test:integration` (требует `DATABASE_URL`)
- Тесты очищают БД перед запуском и после (`DELETE FROM transactions/wallets/users`)

### 1.4 Stateless Design — Верификация

Проверено:
- **Нет мутабельного состояния** в сервисах — все `private` поля помечены `readonly`
- **Конфиг** загружается один раз при старте (read-only `AppConfig`)
- **Все данные** хранятся в PostgreSQL (wallets, transactions, users)
- **Нет сессий** — каждый запрос полностью самодостаточен
- **Идемпотентность** через DB constraint, не in-memory cache
- **Daily limits** вычисляются SQL-запросом, не in-memory счётчиком

→ Сервис можно запустить в N экземплярах за load balancer без конфликтов.

### 1.5 Smoke-тесты и Pre-push Hook

**Smoke-тест** (`scripts/smoke-test.sh`):
- Health check (200)
- Валидация negative amount (400)
- Валидация invalid UUID (400)
- Non-existent user (404)
- Balance for non-existent user (404)
- Security headers: X-Powered-By отсутствует, X-Content-Type-Options: nosniff присутствует

**Pre-push hook** через **husky** (`.husky/pre-push`):
- `tsc --noEmit` — проверка компиляции
- `jest --passWithNoTests` — запуск unit-тестов
- Установлен через `husky` (v9) — `npm run prepare` конфигурирует git hooks
- Резервная копия в `scripts/pre-push.sh` для ручной установки

### 1.6 .gitignore

Созданы `.gitignore` файлы (root + wallet):
- `node_modules/`, `dist/`, `coverage/`
- `.env`, `.env.*` (кроме `.env.example`)
- IDE файлы, OS файлы
- `pgdata/` (Docker volumes)
- Логи

Создан `.env.example` с документированными переменными.

### 1.7 Документация запуска (SETUP.md)

`wallet/SETUP.md` содержит:
1. Prerequisites (Node.js, Docker)
2. Запуск PostgreSQL через docker compose
3. Установка зависимостей
4. Конфигурация (таблица env-переменных)
5. Миграция БД
6. Seed данных
7. Запуск сервиса (dev/prod)
8. Верификация (`curl /health`)
9. Запуск тестов (unit / integration / smoke)
10. Установка pre-push hook
11. API endpoints reference
12. Остановка и troubleshooting

### 1.8 JSDoc и комментарии

Добавлены JSDoc к ключевым бизнес-методам:
- `WalletService.topup()` — описание логики (auto-create wallet, pessimistic locking, idempotency)
- `WalletService.charge()` — описание порядка проверок (user → wallet → balance → limit)
- Все методы `WalletRepository` уже имели JSDoc с предыдущего этапа
- Все helper-функции документированы

---

## 2. Self-Review: найденные и исправленные проблемы

### 2.1 Idempotency validation не проверяла `reason` (исправлено)

**Проблема:** `validateIdempotencyParams()` проверяла `userId`, `amount`, `currency`, `type`, но не `reason`. Две charge-операции с одним idempotency key и разными reason возвращали бы успех без предупреждения.

**Решение:** Добавлен опциональный `reason?: string` в параметры валидации. Для CHARGE-операций reason передаётся и проверяется.

### 2.2 Currency field принимал произвольные строки (исправлено)

**Проблема:** `currency` валидировался только как `@IsString() @MaxLength(10)`, что допускало цифры, спецсимволы, пробелы.

**Решение:** Добавлен `@Matches(/^[A-Za-z]{3,10}$/)` в TopupDto и ChargeDto — только буквы, 3-10 символов.

### 2.3 Reason field допускал CRLF injection (исправлено)

**Проблема:** `reason` до 500 символов без ограничений на содержимое → CRLF injection в логах.

**Решение:** Добавлен `@Matches(/^[^\r\n]*$/)` — запрет символов переноса строки.

### 2.4 Integration test: daily limit проверялся неверно (исправлено)

**Проблема:** Тест на daily limit не работал — к моменту проверки баланс был меньше суммы charge, и срабатывала `INSUFFICIENT_FUNDS` раньше `LIMIT_EXCEEDED`.

**Решение:** Добавлен дополнительный topup перед проверкой лимита, чтобы баланс был достаточным, и проверялся именно лимит.

### 2.5 Race condition recovery не была покрыта тестами (исправлено)

**Проблема:** `handleUniqueViolationOrRethrow` — критический путь обработки конкурентных запросов — не имел ни одного unit-теста.

**Решение:** Добавлены 6 unit-тестов:
- Recovery при topup (unique violation → re-read → idempotent replay)
- Recovery при charge (аналогично)
- Conflict при несовпадении параметров после recovery
- Rethrow при отсутствии winning transaction
- Rethrow при non-unique-violation ошибках (connection lost и т.п.)
- Conflict при несовпадении reason в charge idempotent replay

### 2.6 PORT=0 не проходил валидацию конфига (исправлено)

**Проблема:** Integration tests ставили `PORT=0` для random port, но `loadAppConfig()` отклоняет `port <= 0`.

**Решение:** В тесте установлен `PORT=3847` — произвольный валидный порт (supertest не использует его, работая через `app.getHttpServer()`).

---

## 3. Итоговая статистика

| Метрика | Значение |
|---------|----------|
| Unit-тесты | 38 (все проходят) |
| Интеграционные тесты | 21 (все проходят) |
| Всего тестов | **59** |
| Smoke-тесты | 7 проверок |
| TypeScript strict | 0 ошибок |
| Новые зависимости | `helmet`, `@nestjs/throttler`, `husky` |
| Новые файлы | 9 (`integration spec`, `jest.integration.config`, `smoke-test.sh`, `pre-push.sh`, `.husky/pre-push`, `.gitignore` ×2, `SETUP.md`, `.env.example`) |
| Изменённые файлы | 8 (`main.ts`, `app.module.ts`, `charge.dto.ts`, `topup.dto.ts`, `wallet.service.ts`, `http-exception.filter.ts`, `constants/index.ts`, `package.json`) |

---

## 4. Архитектурные решения

### Почему ThrottlerGuard как APP_GUARD
- Применяется ко всем endpoints автоматически
- Не нужно декорировать каждый контроллер
- Per-IP ограничение (по умолчанию `@nestjs/throttler`) — подходит для API без аутентификации

### Почему GlobalExceptionFilter вместо per-controller catch
- Единая точка обработки ошибок
- Гарантирует, что ни один unhandled exception не утечёт к клиенту
- Обрабатывает `ThrottlerException` отдельно от бизнес-ошибок

### Почему отдельный jest config для интеграционных тестов
- Unit-тесты (`jest.config.ts`) — `rootDir: 'src'`, быстрые, без зависимостей
- Integration-тесты (`jest.integration.config.ts`) — `rootDir: '.'`, требуют PostgreSQL
- Можно запускать независимо: `npm test` vs `npm run test:integration`
