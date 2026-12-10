import { createHash } from 'node:crypto';
import type { LedgerRepository } from '../db/repository.js';
import { NotFoundError, ValidationError } from './errors.js';
import {
  formatAmount,
  parseNonNegativeAmount,
  parsePositiveAmount,
} from './money.js';
import type {
  AccountDTO,
  AccountRecord,
  CreateAccountInput,
  CreateTransferInput,
  CreateTransferResult,
  DepositInput,
  PaginatedResult,
  PaginationParams,
  TransferDTO,
  TransferRecord,
} from './types.js';

const CURRENCY_PATTERN = /^[A-Z]{3}$/;

function normalizeCurrency(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (!CURRENCY_PATTERN.test(upper)) {
    throw new ValidationError(
      'currency must be a 3-letter ISO currency code (e.g. "USD")'
    );
  }
  return upper;
}

function hashApiKeyScope(apiKey: string): string {
  return createHash('sha256').update(apiKey, 'utf8').digest('hex');
}

function hashTransferPayload(payload: {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: bigint;
  currency: string;
}): string {
  const canonical = JSON.stringify({
    fromAccountId: payload.fromAccountId,
    toAccountId: payload.toAccountId,
    amountMinor: payload.amountMinor.toString(),
    currency: payload.currency,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function toAccountDTO(record: AccountRecord): AccountDTO {
  return {
    id: record.id,
    name: record.name,
    currency: record.currency,
    balance: formatAmount(record.balanceMinor),
    createdAt: record.createdAt,
  };
}

export function toTransferDTO(record: TransferRecord): TransferDTO {
  return {
    id: record.id,
    fromAccountId: record.fromAccountId,
    toAccountId: record.toAccountId,
    amount: formatAmount(record.amountMinor),
    currency: record.currency,
    status: record.status,
    idempotencyKey: record.idempotencyKey,
    createdAt: record.createdAt,
    postedAt: record.postedAt,
  };
}

export class LedgerService {
  constructor(private readonly repo: LedgerRepository) {}

  async createAccount(input: CreateAccountInput): Promise<AccountDTO> {
    const name = input.name.trim();
    if (name.length === 0 || name.length > 120) {
      throw new ValidationError(
        'name must be a non-empty string up to 120 characters'
      );
    }
    const currency = normalizeCurrency(input.currency);
    const initialBalanceMinor =
      input.initialBalance !== undefined
        ? parseNonNegativeAmount(input.initialBalance, 'initialBalance')
        : 0n;

    const record = await this.repo.createAccount({
      name,
      currency,
      initialBalanceMinor,
    });
    return toAccountDTO(record);
  }

  async getAccount(id: string): Promise<AccountDTO> {
    const record = await this.repo.getAccountById(id);
    if (!record) {
      throw new NotFoundError(`Account ${id} not found`);
    }
    return toAccountDTO(record);
  }

  async listAccounts(
    params: PaginationParams
  ): Promise<PaginatedResult<AccountDTO>> {
    const result = await this.repo.listAccounts(params);
    return {
      data: result.data.map(toAccountDTO),
      pagination: result.pagination,
    };
  }

  async deposit(input: DepositInput): Promise<AccountDTO> {
    const currency = normalizeCurrency(input.currency);
    const amountMinor = parsePositiveAmount(input.amount, 'amount');
    const updated = await this.repo.depositToAccount({
      accountId: input.accountId,
      amountMinor,
      currency,
    });
    return toAccountDTO(updated);
  }

  async createTransfer(
    input: CreateTransferInput,
    apiKey: string
  ): Promise<CreateTransferResult> {
    if (input.fromAccountId === input.toAccountId) {
      throw new ValidationError(
        'fromAccountId and toAccountId must be different accounts'
      );
    }

    const idempotencyKey = input.idempotencyKey.trim();
    if (idempotencyKey.length === 0 || idempotencyKey.length > 255) {
      throw new ValidationError(
        'idempotencyKey must be a non-empty string up to 255 characters'
      );
    }

    const currency = normalizeCurrency(input.currency);
    const amountMinor = parsePositiveAmount(input.amount, 'amount');

    const requestHash = hashTransferPayload({
      fromAccountId: input.fromAccountId,
      toAccountId: input.toAccountId,
      amountMinor,
      currency,
    });

    const result = await this.repo.executeTransfer({
      fromAccountId: input.fromAccountId,
      toAccountId: input.toAccountId,
      amountMinor,
      currency,
      idempotencyKey,
      idempotencyScope: hashApiKeyScope(apiKey),
      requestHash,
    });

    return {
      transfer: toTransferDTO(result.transfer),
      idempotentReplay: result.idempotentReplay,
    };
  }

  async getTransfer(id: string): Promise<TransferDTO> {
    const record = await this.repo.getTransferById(id);
    if (!record) {
      throw new NotFoundError(`Transfer ${id} not found`);
    }
    return toTransferDTO(record);
  }

  async listAccountTransfers(
    accountId: string,
    params: PaginationParams
  ): Promise<PaginatedResult<TransferDTO>> {
    const result = await this.repo.listTransfersForAccount(accountId, params);
    return {
      data: result.data.map(toTransferDTO),
      pagination: result.pagination,
    };
  }
}
