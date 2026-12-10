export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Missing or invalid API key') {
    super(401, 'UNAUTHORIZED', message);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, code = 'VALIDATION_ERROR') {
    super(400, code, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(404, 'NOT_FOUND', message);
  }
}

export class InsufficientFundsError extends AppError {
  constructor(accountId: string) {
    super(
      409,
      'INSUFFICIENT_FUNDS',
      `Account ${accountId} has insufficient funds for this transfer`
    );
  }
}

export class IdempotencyConflictError extends AppError {
  constructor(
    message = 'Idempotency key was already used with a different request payload'
  ) {
    super(409, 'IDEMPOTENCY_CONFLICT', message);
  }
}

export class CurrencyMismatchError extends AppError {
  constructor(message: string) {
    super(409, 'CURRENCY_MISMATCH', message);
  }
}
