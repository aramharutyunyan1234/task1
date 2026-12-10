import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { InMemoryLedgerRepository } from '../src/db/inMemoryLedgerRepository.js';
import type { LedgerRepository } from '../src/db/repository.js';
import { LedgerService } from '../src/domain/ledgerService.js';
import { createAppServer } from '../src/routes/server.js';

const KEY_A = 'test-api-key-alpha';
const KEY_B = 'test-api-key-beta';

interface JsonResponse<T = any> {
  status: number;
  body: T;
}

async function requestJson<T = any>(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  } = {}
): Promise<JsonResponse<T>> {
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
  };

  let bodyStr: string | undefined;
  if (options.rawBody !== undefined) {
    bodyStr = options.rawBody;
    headers['Content-Type'] ??= 'application/json';
  } else if (options.body !== undefined) {
    bodyStr = JSON.stringify(options.body);
    headers['Content-Type'] ??= 'application/json';
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: bodyStr,
  });

  const text = await res.text();
  const parsed = text.length > 0 ? (JSON.parse(text) as T) : (null as T);
  return { status: res.status, body: parsed };
}

describe('Ledger Transfer Service', () => {
  let server: http.Server;
  let baseUrl: string;
  let cleanupDb: (() => Promise<void>) | null = null;

  beforeEach(async () => {
    let repo: LedgerRepository;
    const testDbUrl = process.env.TEST_DATABASE_URL;

    if (testDbUrl) {
      const pgModule = 'pg';
      const { Pool } = (await import(pgModule)) as typeof import('pg');
      const migrateModule = '../src/db/migrate.js';
      const { runMigrations } = (await import(migrateModule)) as typeof import('../src/db/migrate.js');
      const pgRepoModule = '../src/db/postgresLedgerRepository.js';
      const { PostgresLedgerRepository } = (await import(pgRepoModule)) as typeof import('../src/db/postgresLedgerRepository.js');
      const pool = new Pool({ connectionString: testDbUrl });
      await runMigrations(pool);
      await pool.query(
        'TRUNCATE TABLE idempotency_keys, transfers, accounts RESTART IDENTITY CASCADE'
      );
      repo = new PostgresLedgerRepository(pool);
      cleanupDb = () => pool.end();
    } else {
      repo = new InMemoryLedgerRepository();
      cleanupDb = null;
    }

    const service = new LedgerService(repo);
    server = createAppServer(service, {
      apiKeys: new Set([KEY_A, KEY_B]),
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    if (cleanupDb) {
      await cleanupDb();
    }
  });

  it('GET /health returns 200 without authentication', async () => {
    const res = await requestJson(baseUrl, '/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  it('enforces API key auth via Bearer or X-Api-Key and rejects invalid/missing keys with 401', async () => {
    const missing = await requestJson(baseUrl, '/accounts');
    assert.equal(missing.status, 401);
    assert.equal(missing.body.error.code, 'UNAUTHORIZED');

    const invalid = await requestJson(baseUrl, '/accounts', {
      headers: { Authorization: 'Bearer wrong-key' },
    });
    assert.equal(invalid.status, 401);

    const withBearer = await requestJson(baseUrl, '/accounts', {
      headers: { Authorization: `Bearer ${KEY_A}` },
    });
    assert.equal(withBearer.status, 200);

    const withXApiKey = await requestJson(baseUrl, '/accounts', {
      headers: { 'X-Api-Key': KEY_B },
    });
    assert.equal(withXApiKey.status, 200);
  });

  it('smoke flow: create accounts -> deposit -> transfer -> verify balances & paginated history', async () => {
    const aliceRes = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'alice-operating', currency: 'USD' },
    });
    assert.equal(aliceRes.status, 201);
    assert.equal(aliceRes.body.balance, '0.00');
    assert.equal(aliceRes.body.currency, 'USD');

    const bobRes = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'bob-operating', currency: 'USD' },
    });
    assert.equal(bobRes.status, 201);

    const depRes = await requestJson(
      baseUrl,
      `/accounts/${aliceRes.body.id}/deposits`,
      {
        method: 'POST',
        headers: { 'X-Api-Key': KEY_A },
        body: { amount: '100.00', currency: 'USD' },
      }
    );
    assert.equal(depRes.status, 200);
    assert.equal(depRes.body.balance, '100.00');

    const t1 = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY_A}` },
      body: {
        fromAccountId: aliceRes.body.id,
        toAccountId: bobRes.body.id,
        amount: '10.50',
        currency: 'USD',
        idempotencyKey: 'tx-1',
      },
    });
    assert.equal(t1.status, 201);
    assert.equal(t1.body.status, 'posted');
    assert.equal(t1.body.amount, '10.50');

    const t2 = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY_A}` },
      body: {
        fromAccountId: aliceRes.body.id,
        toAccountId: bobRes.body.id,
        amount: '5.25',
        currency: 'USD',
        idempotencyKey: 'tx-2',
      },
    });
    assert.equal(t2.status, 201);

    const aliceAfter = await requestJson(
      baseUrl,
      `/accounts/${aliceRes.body.id}`,
      { headers: { 'X-Api-Key': KEY_A } }
    );
    const bobAfter = await requestJson(
      baseUrl,
      `/accounts/${bobRes.body.id}`,
      { headers: { 'X-Api-Key': KEY_A } }
    );
    assert.equal(aliceAfter.body.balance, '84.25');
    assert.equal(bobAfter.body.balance, '15.75');

    const fetchedT1 = await requestJson(baseUrl, `/transfers/${t1.body.id}`, {
      headers: { 'X-Api-Key': KEY_A },
    });
    assert.equal(fetchedT1.status, 200);
    assert.equal(fetchedT1.body.id, t1.body.id);

    const page1 = await requestJson(
      baseUrl,
      `/accounts/${aliceRes.body.id}/transfers?limit=1`,
      { headers: { 'X-Api-Key': KEY_A } }
    );
    assert.equal(page1.status, 200);
    assert.equal(page1.body.data.length, 1);
    assert.equal(page1.body.data[0].id, t2.body.id);
    assert.ok(page1.body.pagination.nextCursor);

    const page2 = await requestJson(
      baseUrl,
      `/accounts/${aliceRes.body.id}/transfers?limit=1&cursor=${encodeURIComponent(
        page1.body.pagination.nextCursor
      )}`,
      { headers: { 'X-Api-Key': KEY_A } }
    );
    assert.equal(page2.status, 200);
    assert.equal(page2.body.data.length, 1);
    assert.equal(page2.body.data[0].id, t1.body.id);
    assert.equal(page2.body.pagination.nextCursor, null);
  });

  it('idempotency: replays same transfer on identical payload, returns 409 on payload mismatch, and scopes per API key', async () => {
    const a = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'a', currency: 'USD', initialBalance: '50.00' },
    });
    const b = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'b', currency: 'USD' },
    });

    const payload = {
      fromAccountId: a.body.id,
      toAccountId: b.body.id,
      amount: '12.00',
      currency: 'USD',
      idempotencyKey: 'shared-key-001',
    };

    const first = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: payload,
    });
    assert.equal(first.status, 201);

    const replay = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: payload,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.id, first.body.id);

    const conflict = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { ...payload, amount: '13.00' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');

    const otherClient = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_B },
      body: payload,
    });
    assert.equal(otherClient.status, 201);
    assert.notEqual(otherClient.body.id, first.body.id);

    const aFinal = await requestJson(baseUrl, `/accounts/${a.body.id}`, {
      headers: { 'X-Api-Key': KEY_A },
    });
    assert.equal(aFinal.body.balance, '26.00');
  });

  it('insufficient funds returns 409 INSUFFICIENT_FUNDS and leaves balances unchanged', async () => {
    const a = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'a', currency: 'USD', initialBalance: '10.00' },
    });
    const b = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'b', currency: 'USD' },
    });

    const res = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: {
        fromAccountId: a.body.id,
        toAccountId: b.body.id,
        amount: '10.01',
        currency: 'USD',
        idempotencyKey: 'overdraw-1',
      },
    });

    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INSUFFICIENT_FUNDS');

    const aAfter = await requestJson(baseUrl, `/accounts/${a.body.id}`, {
      headers: { 'X-Api-Key': KEY_A },
    });
    const bAfter = await requestJson(baseUrl, `/accounts/${b.body.id}`, {
      headers: { 'X-Api-Key': KEY_A },
    });
    assert.equal(aAfter.body.balance, '10.00');
    assert.equal(bAfter.body.balance, '0.00');
  });

  it('handles malformed JSON, invalid amounts, self-transfers, and currency mismatches cleanly without crashing', async () => {
    const badJson = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      rawBody: '{ invalid json',
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.error.code, 'INVALID_JSON');

    const a = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'usd-acc', currency: 'USD', initialBalance: '50.00' },
    });
    const eur = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'eur-acc', currency: 'EUR' },
    });

    const selfTx = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: {
        fromAccountId: a.body.id,
        toAccountId: a.body.id,
        amount: '5.00',
        currency: 'USD',
        idempotencyKey: 'self-1',
      },
    });
    assert.equal(selfTx.status, 400);

    const negAmount = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: {
        fromAccountId: a.body.id,
        toAccountId: eur.body.id,
        amount: '-5.00',
        currency: 'USD',
        idempotencyKey: 'neg-1',
      },
    });
    assert.equal(negAmount.status, 400);

    const currMismatch = await requestJson(baseUrl, '/transfers', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: {
        fromAccountId: a.body.id,
        toAccountId: eur.body.id,
        amount: '5.00',
        currency: 'USD',
        idempotencyKey: 'curr-1',
      },
    });
    assert.equal(currMismatch.status, 409);
    assert.equal(currMismatch.body.error.code, 'CURRENCY_MISMATCH');
  });

  it('Stretch A (concurrency): parallel debits cannot overdraw and bidirectional transfers never deadlock', async () => {
    const alice = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'alice', currency: 'USD', initialBalance: '100.00' },
    });
    const bob = await requestJson(baseUrl, '/accounts', {
      method: 'POST',
      headers: { 'X-Api-Key': KEY_A },
      body: { name: 'bob', currency: 'USD', initialBalance: '100.00' },
    });

    const parallelDebits = Array.from({ length: 20 }, (_, idx) =>
      requestJson(baseUrl, '/transfers', {
        method: 'POST',
        headers: { 'X-Api-Key': KEY_A },
        body: {
          fromAccountId: alice.body.id,
          toAccountId: bob.body.id,
          amount: '60.00',
          currency: 'USD',
          idempotencyKey: `race-debit-${idx}`,
        },
      })
    );

    const results = await Promise.all(parallelDebits);
    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter(
      (r) => r.status === 409 && r.body.error.code === 'INSUFFICIENT_FUNDS'
    );

    assert.equal(created.length, 1);
    assert.equal(rejected.length, 19);

    const bidirectional = Array.from({ length: 20 }, (_, idx) => {
      const forward = idx % 2 === 0;
      return requestJson(baseUrl, '/transfers', {
        method: 'POST',
        headers: { 'X-Api-Key': KEY_A },
        body: {
          fromAccountId: forward ? alice.body.id : bob.body.id,
          toAccountId: forward ? bob.body.id : alice.body.id,
          amount: '1.00',
          currency: 'USD',
          idempotencyKey: `bidir-${idx}`,
        },
      });
    });

    const bidirResults = await Promise.all(bidirectional);
    for (const r of bidirResults) {
      assert.equal(r.status, 201);
    }

    const aliceFinal = await requestJson(
      baseUrl,
      `/accounts/${alice.body.id}`,
      { headers: { 'X-Api-Key': KEY_A } }
    );
    const bobFinal = await requestJson(baseUrl, `/accounts/${bob.body.id}`, {
      headers: { 'X-Api-Key': KEY_A },
    });

    assert.equal(aliceFinal.body.balance, '40.00');
    assert.equal(bobFinal.body.balance, '160.00');
  });
});
