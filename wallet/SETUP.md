# Wallet Service — Local Setup Guide

## Prerequisites

- **Node.js** ≥ 18.x
- **Docker** & **Docker Compose** (for PostgreSQL)
- **npm** (comes with Node.js)

## 1. Start PostgreSQL

```bash
cd wallet
docker compose up -d
```

This starts PostgreSQL 16 on **port 5433** (mapped from container's 5432).

Wait for healthy status:

```bash
docker compose ps   # should show "healthy"
```

## 2. Install Dependencies

```bash
cd wallet
npm install
```

## 3. Configure Environment

Create `.env` from the example:

```bash
cp .env.example .env
```

Default values (`.env`):

| Variable             | Default                                                  | Description                        |
|----------------------|----------------------------------------------------------|------------------------------------|
| `PORT`               | `3000`                                                   | HTTP server port                   |
| `DATABASE_URL`       | `postgres://wallet:wallet_secret@localhost:5433/wallet`  | PostgreSQL connection string       |
| `DAILY_CHARGE_LIMIT` | `10000`                                                  | Max daily charge per user/currency |
| `CORS_ORIGIN`        | `*`                                                      | Allowed CORS origin(s)             |

## 4. Run Database Migrations

```bash
cat src/database/migrations/0000_init.sql | docker exec -i wallet-postgres psql -U wallet -d wallet
```

## 5. Seed Test Data (Optional)

```bash
npm run db:seed
```

Creates sample users, wallets, and transactions.

## 6. Start the Service

```bash
# Development (with hot-reload)
npm run start:dev

# Production build
npm run build
npm run start:prod
```

Service will be available at `http://localhost:3000`.

## 7. Verify

```bash
curl http://localhost:3000/health
# → {"status":"ok"}
```

## Running Tests

### Unit Tests

```bash
npm test               # run once
npm run test:watch     # watch mode
npm run test:cov       # with coverage
```

### Integration Tests

Requires running PostgreSQL (step 1).

```bash
DATABASE_URL=postgres://wallet:wallet_secret@localhost:5433/wallet npm run test:integration
```

### All Tests

```bash
DATABASE_URL=postgres://wallet:wallet_secret@localhost:5433/wallet npm run test:all
```

### Smoke Tests

Requires the service to be running (step 6).

```bash
./scripts/smoke-test.sh                    # default: http://localhost:3000
./scripts/smoke-test.sh http://host:port   # custom URL
```

## Pre-Push Hook (Husky)

Automatically runs `tsc --noEmit` and unit tests before `git push`.

Husky is configured automatically on `npm install` (via the `prepare` script):

```bash
npm install   # husky hooks are set up automatically
```

To verify the hook is installed:

```bash
ls -la ../.husky/pre-push   # should exist and be executable
```

Manual installation (if husky's prepare didn't run):

```bash
cp scripts/pre-push.sh ../.git/hooks/pre-push
chmod +x ../.git/hooks/pre-push
```

## API Endpoints

| Method | Path      | Description                          |
|--------|-----------|--------------------------------------|
| GET    | `/health` | Health check                         |
| POST   | `/topup`  | Top up wallet (auto-creates wallet)  |
| POST   | `/charge` | Charge wallet (deduct funds)         |
| GET    | `/balance` | Get user balance and transactions   |

## Stopping

```bash
docker compose down       # stop PostgreSQL
docker compose down -v    # stop + delete data volume
```

## Troubleshooting

| Issue                          | Solution                                                    |
|--------------------------------|-------------------------------------------------------------|
| Port 5433 already in use       | `docker ps` to find conflicting container, stop it          |
| Tables don't exist             | Re-run migration (step 4)                                   |
| `MODULE_NOT_FOUND`             | Run `npm install`                                           |
| Connection refused to Postgres | Ensure Docker is running and `docker compose ps` is healthy |
