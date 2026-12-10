import type {
  AccountRecord,
  PaginatedResult,
  PaginationParams,
  TransferRecord,
} from '../domain/types.js';

export interface CreateAccountParams {
  name: string;
  currency: string;
  initialBalanceMinor: bigint;
}

export interface ExecuteTransferParams {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: bigint;
  currency: string;
  idempotencyKey: string;
  idempotencyScope: string;
  requestHash: string;
}

export interface ExecuteTransferResult {
  transfer: TransferRecord;
  idempotentReplay: boolean;
}

export interface DepositParams {
  accountId: string;
  amountMinor: bigint;
  currency: string;
}

export interface LedgerRepository {
  createAccount(params: CreateAccountParams): Promise<AccountRecord>;
  getAccountById(id: string): Promise<AccountRecord | null>;
  listAccounts(params: PaginationParams): Promise<PaginatedResult<AccountRecord>>;
  depositToAccount(params: DepositParams): Promise<AccountRecord>;
  executeTransfer(params: ExecuteTransferParams): Promise<ExecuteTransferResult>;
  getTransferById(id: string): Promise<TransferRecord | null>;
  listTransfersForAccount(
    accountId: string,
    params: PaginationParams
  ): Promise<PaginatedResult<TransferRecord>>;
}
