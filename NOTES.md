# Ledger Transfer Service — Engineering Notes

## How to Run & Test

### 1. Start PostgreSQL + API with Docker Compose

```bash
cp .env.example .env
docker compose up --build
```

### 2. Run Locally (PostgreSQL via Docker + Node dev server)

```bash
cp .env.example .env
docker compose up -d postgres
npm install
npm run dev
```

On startup, `src/index.ts` automatically runs SQL migrations from `migrations/001_init.sql`. You can also run migrations explicitly with `npm run migrate`.

### 3. Run Tests

Run the test suite against the in-memory repository (no DB required):

```bash
npm test
```

Run the exact same integration & concurrency suite against live PostgreSQL:

```bash
docker compose up -d postgres
TEST_DATABASE_URL=postgres://ledger:ledger@localhost:5432/ledger npm test
```

## Endpoint Summary

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | No | Health check (`{ "status": "ok" }`) |
| `POST` | `/accounts` | Yes | Create account (`balance` defaults to `"0.00"`; optional `initialBalance`) |
| `GET` | `/accounts` | Yes | List accounts (`limit`, `cursor`) |
| `GET` | `/accounts/:id` | Yes | Fetch account metadata and current balance |
| `POST` | `/accounts/:id/deposits` | Yes | Credit funds to an account (helper for funding accounts) |
| `POST` | `/transfers` | Yes | Post a transfer between two accounts (idempotent) |
| `GET` | `/transfers/:id` | Yes | Fetch a single transfer |
| `GET` | `/accounts/:id/transfers` | Yes | List transfers for an account (newest first, `limit`, `cursor`) |

## Architecture & Folder Structure

- `src/routes/` — HTTP server, edge validation (`validation.ts`), constant-time API key auth (`auth.ts`), and JSON error envelope (`server.ts`).
- `src/domain/` — Fixed-point `bigint` money math (`money.ts`), typed domain errors (`errors.ts`), and business orchestration (`ledgerService.ts`).
- `src/db/` — Repository interface (`repository.ts`), PostgreSQL implementation (`postgresLedgerRepository.ts`), SQL migration runner (`migrate.ts`), and in-memory test double (`inMemoryLedgerRepository.ts`).
- `migrations/001_init.sql` — PostgreSQL schema (`accounts`, `transfers`, `idempotency_keys`) with `CHECK (balance_minor >= 0)` and keyset pagination indexes.

## Design Decisions

- **Money Representation**: All monetary amounts are validated as positive decimal strings (up to 2 decimal places) and stored as `BIGINT` minor units (`bigint` in TypeScript, e.g., `"10.50"` → `1050n`). Floating-point arithmetic is never used.
- **Idempotency**:
  - Accepted via `idempotencyKey` in the `POST /transfers` body or `Idempotency-Key` header (if both are supplied and differ, `400` is returned).
  - Keys are **scoped per API key** (`sha256(apiKey):idempotencyKey`) so separate internal clients cannot collide or probe each other's keys.
  - Replaying the same key with the exact same normalized payload returns `200` with the original transfer; replaying with a different payload returns `409 IDEMPOTENCY_CONFLICT`. Initial creation returns `201`.
- **Pagination**: Keyset cursor pagination (`limit` default `20`, max `100`, opaque base64url `cursor` backed by `seq BIGSERIAL`).

## Stretch Goal Implemented: A — Concurrent Transfer Safety

`PostgresLedgerRepository.executeTransfer` runs inside a PostgreSQL transaction (`BEGIN` / `COMMIT`):
1. **Idempotency Serialization**: Acquires `pg_advisory_xact_lock(hashtext(scope:key))` at the start of the transaction so simultaneous identical retries serialize cleanly and never double-debit.
2. **Deadlock-Free Account Locking**: Locks both accounts in **deterministic UUID order** (`SELECT ... FROM accounts WHERE id IN ($1, $2) ORDER BY id ASC FOR UPDATE`), preventing deadlocks during simultaneous bidirectional transfers (`A → B` and `B → A`).
3. **Database-Level Invariant**: `accounts.balance_minor` enforces `CHECK (balance_minor >= 0)` in addition to the domain balance check returning `409 INSUFFICIENT_FUNDS`.

## Example `curl` Commands

```bash
export API_KEY="dev-key-local-1"
export BASE_URL="http://localhost:3000"

# 1. Health check
curl -s "$BASE_URL/health"

# 2. Create Alice and Bob accounts
ALICE=$(curl -s -X POST "$BASE_URL/accounts" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"alice-operating","currency":"USD","initialBalance":"100.00"}')
ALICE_ID=$(echo "$ALICE" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.id)")

BOB=$(curl -s -X POST "$BASE_URL/accounts" \
  -H "X-Api-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"bob-operating","currency":"USD"}')
BOB_ID=$(echo "$BOB" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.id)")

# 3. Post a transfer
curl -s -X POST "$BASE_URL/transfers" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"fromAccountId\":\"$ALICE_ID\",\"toAccountId\":\"$BOB_ID\",\"amount\":\"10.50\",\"currency\":\"USD\",\"idempotencyKey\":\"client-retry-001\"}"

# 4. Replay the same transfer (returns 200 with original transfer)
curl -i -s -X POST "$BASE_URL/transfers" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"fromAccountId\":\"$ALICE_ID\",\"toAccountId\":\"$BOB_ID\",\"amount\":\"10.50\",\"currency\":\"USD\",\"idempotencyKey\":\"client-retry-001\"}"

# 5. Query account balance and transfer history
curl -s "$BASE_URL/accounts/$ALICE_ID" -H "X-Api-Key: $API_KEY"
curl -s "$BASE_URL/accounts/$ALICE_ID/transfers?limit=10" -H "X-Api-Key: $API_KEY"
```
