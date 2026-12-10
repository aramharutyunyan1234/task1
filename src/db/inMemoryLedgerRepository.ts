import { randomUUID } from 'node:crypto';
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

interface StoredIdempotencyEntry {
  requestHash: string;
  transferId: string;
}

interface InternalAccount extends AccountRecord {
  seq: number;
}

interface InternalTransfer extends TransferRecord {
  seq: number;
}

/**
 * Simple async FIFO mutex for serializing critical sections per resource key.
 */
class KeyedMutex {
  private readonly queues = new Map<string, Promise<void>>();

  async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });

    const chained = prev.then(() => next);
    this.queues.set(key, chained);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(key) === chained) {
        this.queues.delete(key);
      }
    }
  }

  /**
   * Acquires locks for multiple keys in deterministic lexicographical order
   * to guarantee deadlock freedom across concurrent bidirectional transfers.
   */
  async runExclusiveOrdered<T>(
    keys: string[],
    fn: () => Promise<T>
  ): Promise<T> {
    const uniqueSorted = [...new Set(keys)].sort();
    const acquireNext = (idx: number): Promise<T> => {
      const key = uniqueSorted[idx];
      if (key === undefined) {
        return fn();
      }
      return this.runExclusive(key, () => acquireNext(idx + 1));
    };
    return acquireNext(0);
  }
}

function encodeCursor(seq: number): string {
  return Buffer.from(JSON.stringify({ seq }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): number {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8')
    ) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'seq' in parsed &&
      typeof (parsed as { seq: unknown }).seq === 'number' &&
      Number.isInteger((parsed as { seq: unknown }).seq) &&
      (parsed as { seq: number }).seq >= 0
    ) {
      return (parsed as { seq: number }).seq;
    }
  } catch {
    // fall through to ValidationError
  }
  throw new ValidationError('Invalid pagination cursor', 'INVALID_CURSOR');
}

export class InMemoryLedgerRepository implements LedgerRepository {
  private readonly accounts = new Map<string, InternalAccount>();
  private readonly transfers = new Map<string, InternalTransfer>();
  private readonly transfersByAccount = new Map<string, InternalTransfer[]>();
  private readonly idempotencyStore = new Map<string, StoredIdempotencyEntry>();

  private readonly accountMutex = new KeyedMutex();
  private readonly idempotencyMutex = new KeyedMutex();
  private accountSeq = 0;
  private transferSeq = 0;

  async createAccount(params: CreateAccountParams): Promise<AccountRecord> {
    const now = new Date().toISOString();
    const id = randomUUID();
    const account: InternalAccount = {
      id,
      name: params.name,
      currency: params.currency,
      balanceMinor: params.initialBalanceMinor,
      createdAt: now,
      seq: ++this.accountSeq,
    };
    this.accounts.set(id, account);
    this.transfersByAccount.set(id, []);
    return this.cloneAccount(account);
  }

  async getAccountById(id: string): Promise<AccountRecord | null> {
    const account = this.accounts.get(id);
    return account ? this.cloneAccount(account) : null;
  }

  async listAccounts(
    params: PaginationParams
  ): Promise<PaginatedResult<AccountRecord>> {
    const afterSeq = params.cursor ? decodeCursor(params.cursor) : 0;
    const all = Array.from(this.accounts.values())
      .filter((a) => a.seq > afterSeq)
      .sort((a, b) => a.seq - b.seq);

    const slice = all.slice(0, params.limit);
    const hasMore = all.length > params.limit;
    const last = slice[slice.length - 1];

    return {
      data: slice.map((a) => this.cloneAccount(a)),
      pagination: {
        limit: params.limit,
        nextCursor: hasMore && last ? encodeCursor(last.seq) : null,
      },
    };
  }

  async depositToAccount(params: DepositParams): Promise<AccountRecord> {
    return this.accountMutex.runExclusive(params.accountId, async () => {
      const account = this.accounts.get(params.accountId);
      if (!account) {
        throw new NotFoundError(`Account ${params.accountId} not found`);
      }
      if (account.currency !== params.currency) {
        throw new CurrencyMismatchError(
          `Account ${params.accountId} currency is ${account.currency}, got ${params.currency}`
        );
      }
      account.balanceMinor += params.amountMinor;
      return this.cloneAccount(account);
    });
  }

  async executeTransfer(
    params: ExecuteTransferParams
  ): Promise<ExecuteTransferResult> {
    const scopedKey = `${params.idempotencyScope}:${params.idempotencyKey}`;

    return this.idempotencyMutex.runExclusive(scopedKey, async () => {
      const existing = this.idempotencyStore.get(scopedKey);
      if (existing) {
        if (existing.requestHash !== params.requestHash) {
          throw new IdempotencyConflictError();
        }
        const existingTransfer = this.transfers.get(existing.transferId);
        if (!existingTransfer) {
          throw new Error(
            `Invariant violation: missing transfer ${existing.transferId}`
          );
        }
        return {
          transfer: this.cloneTransfer(existingTransfer),
          idempotentReplay: true,
        };
      }

      return this.accountMutex.runExclusiveOrdered(
        [params.fromAccountId, params.toAccountId],
        async () => {
          const fromAccount = this.accounts.get(params.fromAccountId);
          if (!fromAccount) {
            throw new NotFoundError(
              `Source account ${params.fromAccountId} not found`
            );
          }

          const toAccount = this.accounts.get(params.toAccountId);
          if (!toAccount) {
            throw new NotFoundError(
              `Destination account ${params.toAccountId} not found`
            );
          }

          if (fromAccount.currency !== toAccount.currency) {
            throw new CurrencyMismatchError(
              `Account currencies do not match (${fromAccount.currency} vs ${toAccount.currency})`
            );
          }

          if (fromAccount.currency !== params.currency) {
            throw new CurrencyMismatchError(
              `Transfer currency ${params.currency} does not match account currency ${fromAccount.currency}`
            );
          }

          await Promise.resolve();

          if (fromAccount.balanceMinor < params.amountMinor) {
            throw new InsufficientFundsError(fromAccount.id);
          }

          fromAccount.balanceMinor -= params.amountMinor;
          toAccount.balanceMinor += params.amountMinor;

          const now = new Date().toISOString();
          const transfer: InternalTransfer = {
            id: randomUUID(),
            fromAccountId: fromAccount.id,
            toAccountId: toAccount.id,
            amountMinor: params.amountMinor,
            currency: params.currency,
            status: 'posted',
            idempotencyKey: params.idempotencyKey,
            createdAt: now,
            postedAt: now,
            seq: ++this.transferSeq,
          };

          this.transfers.set(transfer.id, transfer);
          this.transfersByAccount.get(fromAccount.id)!.push(transfer);
          this.transfersByAccount.get(toAccount.id)!.push(transfer);

          this.idempotencyStore.set(scopedKey, {
            requestHash: params.requestHash,
            transferId: transfer.id,
          });

          return {
            transfer: this.cloneTransfer(transfer),
            idempotentReplay: false,
          };
        }
      );
    });
  }

  async getTransferById(id: string): Promise<TransferRecord | null> {
    const transfer = this.transfers.get(id);
    return transfer ? this.cloneTransfer(transfer) : null;
  }

  async listTransfersForAccount(
    accountId: string,
    params: PaginationParams
  ): Promise<PaginatedResult<TransferRecord>> {
    if (!this.accounts.has(accountId)) {
      throw new NotFoundError(`Account ${accountId} not found`);
    }

    const beforeSeq = params.cursor
      ? decodeCursor(params.cursor)
      : Number.MAX_SAFE_INTEGER;

    const list = this.transfersByAccount.get(accountId) ?? [];
    const matching: InternalTransfer[] = [];
    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i]!;
      if (item.seq < beforeSeq) {
        matching.push(item);
      }
    }

    const slice = matching.slice(0, params.limit);
    const hasMore = matching.length > params.limit;
    const last = slice[slice.length - 1];

    return {
      data: slice.map((t) => this.cloneTransfer(t)),
      pagination: {
        limit: params.limit,
        nextCursor: hasMore && last ? encodeCursor(last.seq) : null,
      },
    };
  }

  private cloneAccount(a: InternalAccount): AccountRecord {
    return {
      id: a.id,
      name: a.name,
      currency: a.currency,
      balanceMinor: a.balanceMinor,
      createdAt: a.createdAt,
    };
  }

  private cloneTransfer(t: InternalTransfer): TransferRecord {
    return {
      id: t.id,
      fromAccountId: t.fromAccountId,
      toAccountId: t.toAccountId,
      amountMinor: t.amountMinor,
      currency: t.currency,
      status: t.status,
      idempotencyKey: t.idempotencyKey,
      createdAt: t.createdAt,
      postedAt: t.postedAt,
    };
  }
}
