import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  CurrencyMismatchError,
  IdempotencyConflictError,
  InsufficientFundsError,
  NotFoundError,
  ValidationError,
} from '../domain/errors.js';
import type {
  AccountRecord,
  PaginatedResult,
  PaginationParams,
  TransferRecord,
} from '../domain/types.js';
import type {
  CreateAccountParams,
  DepositParams,
  ExecuteTransferParams,
  ExecuteTransferResult,
  LedgerRepository,
} from './repository.js';

interface AccountRow {
  id: string;
  name: string;
  currency: string;
  balance_minor: string;
  seq: string;
  created_at: Date;
}

interface TransferRow {
  id: string;
  from_account_id: string;
  to_account_id: string;
  amount_minor: string;
  currency: string;
  status: 'posted';
  idempotency_key: string;
  seq: string;
  created_at: Date;
  posted_at: Date;
}

interface IdempotencyRow {
  request_hash: string;
  transfer_id: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new NotFoundError(`${label} ${value} not found`);
  }
}

function encodeCursor(seq: string): string {
  return Buffer.from(JSON.stringify({ seq }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): string {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8')
    ) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'seq' in parsed &&
      typeof (parsed as { seq: unknown }).seq === 'string' &&
      /^\d+$/.test((parsed as { seq: string }).seq)
    ) {
      return (parsed as { seq: string }).seq;
    }
  } catch {
    // fall through
  }
  throw new ValidationError('Invalid pagination cursor', 'INVALID_CURSOR');
}

function mapAccountRow(row: AccountRow): AccountRecord {
  return {
    id: row.id,
    name: row.name,
    currency: row.currency.trim(),
    balanceMinor: BigInt(row.balance_minor),
    createdAt: row.created_at.toISOString(),
  };
}

function mapTransferRow(row: TransferRow): TransferRecord {
  return {
    id: row.id,
    fromAccountId: row.from_account_id,
    toAccountId: row.to_account_id,
    amountMinor: BigInt(row.amount_minor),
    currency: row.currency.trim(),
    status: row.status,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at.toISOString(),
    postedAt: row.posted_at.toISOString(),
  };
}

export class PostgresLedgerRepository implements LedgerRepository {
  constructor(private readonly pool: Pool) {}

  async createAccount(params: CreateAccountParams): Promise<AccountRecord> {
    const id = randomUUID();
    const res = await this.pool.query<AccountRow>(
      `INSERT INTO accounts (id, name, currency, balance_minor)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, currency, balance_minor, seq, created_at`,
      [id, params.name, params.currency, params.initialBalanceMinor.toString()]
    );
    return mapAccountRow(res.rows[0]!);
  }

  async getAccountById(id: string): Promise<AccountRecord | null> {
    if (!UUID_PATTERN.test(id)) {
      return null;
    }
    const res = await this.pool.query<AccountRow>(
      `SELECT id, name, currency, balance_minor, seq, created_at
       FROM accounts
       WHERE id = $1`,
      [id]
    );
    return res.rows[0] ? mapAccountRow(res.rows[0]) : null;
  }

  async listAccounts(
    params: PaginationParams
  ): Promise<PaginatedResult<AccountRecord>> {
    const afterSeq = params.cursor ? decodeCursor(params.cursor) : '0';
    const fetchLimit = params.limit + 1;

    const res = await this.pool.query<AccountRow>(
      `SELECT id, name, currency, balance_minor, seq, created_at
       FROM accounts
       WHERE seq > $1::bigint
       ORDER BY seq ASC
       LIMIT $2`,
      [afterSeq, fetchLimit]
    );

    const hasMore = res.rows.length > params.limit;
    const slice = hasMore ? res.rows.slice(0, params.limit) : res.rows;
    const last = slice[slice.length - 1];

    return {
      data: slice.map(mapAccountRow),
      pagination: {
        limit: params.limit,
        nextCursor: hasMore && last ? encodeCursor(last.seq) : null,
      },
    };
  }

  async depositToAccount(params: DepositParams): Promise<AccountRecord> {
    assertUuid(params.accountId, 'Account');

    return this.withTransaction(async (client) => {
      const selectRes = await client.query<AccountRow>(
        `SELECT id, name, currency, balance_minor, seq, created_at
         FROM accounts
         WHERE id = $1
         FOR UPDATE`,
        [params.accountId]
      );
      const account = selectRes.rows[0];
      if (!account) {
        throw new NotFoundError(`Account ${params.accountId} not found`);
      }
      const accountCurrency = account.currency.trim();
      if (accountCurrency !== params.currency) {
        throw new CurrencyMismatchError(
          `Account ${params.accountId} currency is ${accountCurrency}, got ${params.currency}`
        );
      }

      const updateRes = await client.query<AccountRow>(
        `UPDATE accounts
         SET balance_minor = balance_minor + $1::bigint
         WHERE id = $2
         RETURNING id, name, currency, balance_minor, seq, created_at`,
        [params.amountMinor.toString(), params.accountId]
      );
      return mapAccountRow(updateRes.rows[0]!);
    });
  }

  async executeTransfer(
    params: ExecuteTransferParams
  ): Promise<ExecuteTransferResult> {
    assertUuid(params.fromAccountId, 'Source account');
    assertUuid(params.toAccountId, 'Destination account');

    return this.withTransaction(async (client) => {
      // Serialize concurrent retries sharing the same (apiKeyScope, idempotencyKey)
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext($1))`,
        [`${params.idempotencyScope}:${params.idempotencyKey}`]
      );

      const existingIdem = await client.query<IdempotencyRow>(
        `SELECT request_hash, transfer_id
         FROM idempotency_keys
         WHERE idempotency_scope = $1 AND idempotency_key = $2`,
        [params.idempotencyScope, params.idempotencyKey]
      );

      if (existingIdem.rows[0]) {
        const entry = existingIdem.rows[0];
        if (entry.request_hash !== params.requestHash) {
          throw new IdempotencyConflictError();
        }
        const txRes = await client.query<TransferRow>(
          `SELECT id, from_account_id, to_account_id, amount_minor, currency,
                  status, idempotency_key, seq, created_at, posted_at
           FROM transfers
           WHERE id = $1`,
          [entry.transfer_id]
        );
        return {
          transfer: mapTransferRow(txRes.rows[0]!),
          idempotentReplay: true,
        };
      }

      // Lock both accounts in deterministic UUID order to prevent deadlocks
      const lockedRes = await client.query<AccountRow>(
        `SELECT id, name, currency, balance_minor, seq, created_at
         FROM accounts
         WHERE id IN ($1, $2)
         ORDER BY id ASC
         FOR UPDATE`,
        [params.fromAccountId, params.toAccountId]
      );

      const byId = new Map(lockedRes.rows.map((r) => [r.id, r]));
      const fromAccount = byId.get(params.fromAccountId);
      if (!fromAccount) {
        throw new NotFoundError(
          `Source account ${params.fromAccountId} not found`
        );
      }
      const toAccount = byId.get(params.toAccountId);
      if (!toAccount) {
        throw new NotFoundError(
          `Destination account ${params.toAccountId} not found`
        );
      }

      const fromCurrency = fromAccount.currency.trim();
      const toCurrency = toAccount.currency.trim();
      if (fromCurrency !== toCurrency) {
        throw new CurrencyMismatchError(
          `Account currencies do not match (${fromCurrency} vs ${toCurrency})`
        );
      }
      if (fromCurrency !== params.currency) {
        throw new CurrencyMismatchError(
          `Transfer currency ${params.currency} does not match account currency ${fromCurrency}`
        );
      }

      if (BigInt(fromAccount.balance_minor) < params.amountMinor) {
        throw new InsufficientFundsError(fromAccount.id);
      }

      await client.query(
        `UPDATE accounts
         SET balance_minor = balance_minor - $1::bigint
         WHERE id = $2`,
        [params.amountMinor.toString(), params.fromAccountId]
      );

      await client.query(
        `UPDATE accounts
         SET balance_minor = balance_minor + $1::bigint
         WHERE id = $2`,
        [params.amountMinor.toString(), params.toAccountId]
      );

      const transferId = randomUUID();
      const transferRes = await client.query<TransferRow>(
        `INSERT INTO transfers (
           id, from_account_id, to_account_id, amount_minor, currency, status, idempotency_key
         )
         VALUES ($1, $2, $3, $4::bigint, $5, 'posted', $6)
         RETURNING id, from_account_id, to_account_id, amount_minor, currency,
                   status, idempotency_key, seq, created_at, posted_at`,
        [
          transferId,
          params.fromAccountId,
          params.toAccountId,
          params.amountMinor.toString(),
          params.currency,
          params.idempotencyKey,
        ]
      );

      await client.query(
        `INSERT INTO idempotency_keys (
           idempotency_scope, idempotency_key, request_hash, transfer_id
         )
         VALUES ($1, $2, $3, $4)`,
        [
          params.idempotencyScope,
          params.idempotencyKey,
          params.requestHash,
          transferId,
        ]
      );

      return {
        transfer: mapTransferRow(transferRes.rows[0]!),
        idempotentReplay: false,
      };
    });
  }

  async getTransferById(id: string): Promise<TransferRecord | null> {
    if (!UUID_PATTERN.test(id)) {
      return null;
    }
    const res = await this.pool.query<TransferRow>(
      `SELECT id, from_account_id, to_account_id, amount_minor, currency,
              status, idempotency_key, seq, created_at, posted_at
       FROM transfers
       WHERE id = $1`,
      [id]
    );
    return res.rows[0] ? mapTransferRow(res.rows[0]) : null;
  }

  async listTransfersForAccount(
    accountId: string,
    params: PaginationParams
  ): Promise<PaginatedResult<TransferRecord>> {
    assertUuid(accountId, 'Account');

    const existsRes = await this.pool.query(
      `SELECT 1 FROM accounts WHERE id = $1`,
      [accountId]
    );
    if (!existsRes.rowCount || existsRes.rowCount === 0) {
      throw new NotFoundError(`Account ${accountId} not found`);
    }

    const fetchLimit = params.limit + 1;
    const res = params.cursor
      ? await this.pool.query<TransferRow>(
          `SELECT id, from_account_id, to_account_id, amount_minor, currency,
                  status, idempotency_key, seq, created_at, posted_at
           FROM transfers
           WHERE (from_account_id = $1 OR to_account_id = $1)
             AND seq < $2::bigint
           ORDER BY seq DESC
           LIMIT $3`,
          [accountId, decodeCursor(params.cursor), fetchLimit]
        )
      : await this.pool.query<TransferRow>(
          `SELECT id, from_account_id, to_account_id, amount_minor, currency,
                  status, idempotency_key, seq, created_at, posted_at
           FROM transfers
           WHERE from_account_id = $1 OR to_account_id = $1
           ORDER BY seq DESC
           LIMIT $2`,
          [accountId, fetchLimit]
        );

    const hasMore = res.rows.length > params.limit;
    const slice = hasMore ? res.rows.slice(0, params.limit) : res.rows;
    const last = slice[slice.length - 1];

    return {
      data: slice.map(mapTransferRow),
      pagination: {
        limit: params.limit,
        nextCursor: hasMore && last ? encodeCursor(last.seq) : null,
      },
    };
  }

  private async withTransaction<T>(
    fn: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}
