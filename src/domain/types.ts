export type TransferStatus = 'posted';

export interface AccountRecord {
  id: string;
  name: string;
  currency: string;
  balanceMinor: bigint;
  createdAt: string;
}

export interface AccountDTO {
  id: string;
  name: string;
  currency: string;
  balance: string;
  createdAt: string;
}

export interface TransferRecord {
  id: string;
  fromAccountId: string;
  toAccountId: string;
  amountMinor: bigint;
  currency: string;
  status: TransferStatus;
  idempotencyKey: string;
  createdAt: string;
  postedAt: string;
}

export interface TransferDTO {
  id: string;
  fromAccountId: string;
  toAccountId: string;
  amount: string;
  currency: string;
  status: TransferStatus;
  idempotencyKey: string;
  createdAt: string;
  postedAt: string;
}

export interface CreateAccountInput {
  name: string;
  currency: string;
  initialBalance?: string;
}

export interface CreateTransferInput {
  fromAccountId: string;
  toAccountId: string;
  amount: string;
  currency: string;
  idempotencyKey: string;
}

export interface DepositInput {
  accountId: string;
  amount: string;
  currency: string;
}

export interface PaginationParams {
  limit: number;
  cursor?: string;
}

export interface PaginatedResult<T> {
  data: T[];
  pagination: {
    limit: number;
    nextCursor: string | null;
  };
}

export interface CreateTransferResult {
  transfer: TransferDTO;
  idempotentReplay: boolean;
}
