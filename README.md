# Ledger Transfer Service

TypeScript HTTP service backed by PostgreSQL for internal ledger accounts, idempotent transfers, and concurrency-safe balance updates.

See [NOTES.md](./NOTES.md) for architecture details, endpoint reference, design decisions, and `curl` examples.

## Quick Start (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

## Local Development

```bash
cp .env.example .env
docker compose up -d postgres
npm install
npm run dev
```

## Run Tests

```bash
npm test
# Or against live PostgreSQL:
TEST_DATABASE_URL=postgres://ledger:ledger@localhost:5432/ledger npm test
```
