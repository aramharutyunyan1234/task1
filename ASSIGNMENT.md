# Senior Backend Engineer (Node.js) — Take-Home Assessment

**Time box:** 4–6 hours (stop when time is up; partial credit is fine)  
**Runtime:** Node.js 20+  
**Deliverable:** A working HTTP API in this repo + short `NOTES.md` (decisions, tradeoffs, next steps)

You are building a **double-entry Ledger & Transfers API**. The starter is intentionally empty — pick your libraries and implement the service from scratch.

---

## Product brief

Internal services move value between ledger accounts. Clients must create accounts, post transfers safely (including retries), and query balances/history. Correctness under concurrency and clear API design matter more than framework choice.

### Required features

1. **Health**
   - `GET /health` → `200` with `{ "status": "ok" }` (or equivalent)

2. **Authentication**
   - Protect mutating and account/transfer routes with an API key
   - Accept key via `Authorization: Bearer <key>` **or** `X-Api-Key: <key>`
   - Keys loaded from env (see `.env.example`) — never hardcode production secrets
   - `401` when missing/invalid

3. **Accounts**
   - `POST /accounts` — create an account  
     Body example: `{ "name": "alice-operating", "currency": "USD" }`  
     Response: account id, name, currency, createdAt, **balance = 0**
   - `GET /accounts/:id` — return account metadata + **current balance**
   - `GET /accounts` — list accounts (pagination: `limit` + `cursor` or `offset`)

4. **Transfers (core)**
   - `POST /transfers` — move value between two accounts  
     Body example:
     ```json
     {
       "fromAccountId": "...",
       "toAccountId": "...",
       "amount": "10.50",
       "currency": "USD",
       "idempotencyKey": "client-retry-001"
     }
     ```
   - Rules:
     - Amounts are **positive** decimal strings (avoid float math in money paths)
     - `from` and `to` must exist, differ, and share the same currency
     - **Insufficient funds** → `409` (or `422`) with a stable error shape
     - Persist a transfer record with status `posted` and timestamps
   - `GET /transfers/:id` — fetch one transfer
   - `GET /accounts/:id/transfers` — list transfers for an account (newest first, paginated)

5. **Idempotency (required)**
   - `Idempotency-Key` header **or** body `idempotencyKey` (pick one; document it)
   - Replaying the same key with the **same payload** returns the original transfer (`200`/`201` consistent with your design)
   - Same key with a **different payload** → `409` conflict
   - Keys are scoped per API key (or globally — document the choice)

6. **Error model**
   - Consistent JSON errors, e.g. `{ "error": { "code": "INSUFFICIENT_FUNDS", "message": "..." } }`
   - Correct HTTP status usage (`400` validation, `401` auth, `404`, `409`, `500`)
   - No unhandled crash on bad JSON / missing fields

7. **Engineering bar (senior)**
   - TypeScript preferred (JS acceptable if typed boundaries are clear)
   - Clear layering: HTTP / domain / persistence
   - Input validation at the edge
   - At least **smoke/integration tests** for: create accounts → transfer → balances; idempotent replay; insufficient funds
   - `npm run dev` (or documented equivalent) boots the API
   - `README` section in `NOTES.md` or repo README updates: how to run, test, and example `curl`s

### Stretch (optional, score bonus)

Pick **one** if time allows — note which in `NOTES.md`:

- **A.** Concurrent transfer safety (prove two parallel debits cannot overdraw; use transactions/locks)
- **B.** Outbox + webhook: on transfer posted, enqueue delivery to a configured URL with HMAC signature + retry/backoff
- **C.** Statement export: `GET /accounts/:id/statement?from=&to=` returning running balance per entry

### Explicitly out of scope

- Frontend / wallet UI
- Real bank rails / blockchain settlement
- Multi-region deployment, K8s manifests
- Perfect OpenAPI codegen (a short endpoint table in NOTES is enough)

---

## Stack guidance

**Provided:** Node 20+ TypeScript runner shell (`tsx`), empty `src/index.ts`.

**Your choice:**

| Concern | Examples (non-exhaustive) |
|---------|---------------------------|
| HTTP | Fastify, Express, Hono, native `node:http` |
| DB | SQLite, Postgres, or in-memory **if** you still model transactions clearly |
| Validation | Zod, Valibot, TypeBox, Joi |
| Tests | Node test runner, Vitest, Jest |

Add dependencies as needed. Prefer boring, production-realistic choices.

**Money:** store minor units (cents) as integers **or** use a decimal library — explain in `NOTES.md`.

---

## Submission

1. Implement in this repository.
2. Include `.env.example` updates if you add variables.
3. Add `NOTES.md`: architecture, storage choices, idempotency design, what you’d do with another day.
4. Push private repo **or** zip (exclude `node_modules`, local DB files).
5. Include example requests (curl/httpie) that demonstrate the happy path + one failure path.

---

## Rubric overview

| Area | Weight |
|------|--------|
| API correctness (accounts, transfers, balances) | 25% |
| Idempotency & money safety | 25% |
| Auth, validation, error model | 15% |
| Architecture & code quality | 20% |
| Tests & run documentation | 10% |
| Communication (`NOTES.md`) | 5% |

**Auto-fail signals:** floats used as source of truth for balances; no idempotency; unauthenticated writes; app doesn’t start; secrets committed.
