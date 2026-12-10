import type { IncomingMessage } from 'node:http';
import { ValidationError } from '../domain/errors.js';
import type {
  CreateAccountInput,
  CreateTransferInput,
  DepositInput,
  PaginationParams,
} from '../domain/types.js';

const MAX_BODY_BYTES = 64 * 1024; // 64 KB
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export async function readJsonBody(
  req: IncomingMessage
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new ValidationError('Request body exceeds 64KB limit', 'BODY_TOO_LARGE');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) {
    throw new ValidationError('Request body must be valid JSON', 'INVALID_JSON');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError('Malformed JSON in request body', 'INVALID_JSON');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError('Request body must be a JSON object', 'INVALID_JSON');
  }

  return parsed as Record<string, unknown>;
}

function requireNonEmptyString(
  obj: Record<string, unknown>,
  field: string
): string {
  const val = obj[field];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new ValidationError(`${field} is required and must be a non-empty string`);
  }
  return val;
}

export function validateCreateAccountBody(
  body: Record<string, unknown>
): CreateAccountInput {
  const name = requireNonEmptyString(body, 'name');
  const currency = requireNonEmptyString(body, 'currency');

  const result: CreateAccountInput = { name, currency };
  if (body.initialBalance !== undefined) {
    if (typeof body.initialBalance !== 'string') {
      throw new ValidationError('initialBalance must be a decimal string');
    }
    result.initialBalance = body.initialBalance;
  }
  return result;
}

export function validateDepositBody(
  accountId: string,
  body: Record<string, unknown>
): DepositInput {
  const amount = requireNonEmptyString(body, 'amount');
  const currency = requireNonEmptyString(body, 'currency');
  return { accountId, amount, currency };
}

export function validateCreateTransferBody(
  body: Record<string, unknown>,
  headerIdempotencyKey: string | string[] | undefined
): CreateTransferInput {
  const fromAccountId = requireNonEmptyString(body, 'fromAccountId');
  const toAccountId = requireNonEmptyString(body, 'toAccountId');
  const amount = requireNonEmptyString(body, 'amount');
  const currency = requireNonEmptyString(body, 'currency');

  const bodyKey =
    typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim().length > 0
      ? body.idempotencyKey.trim()
      : null;

  const headerKey =
    typeof headerIdempotencyKey === 'string' &&
    headerIdempotencyKey.trim().length > 0
      ? headerIdempotencyKey.trim()
      : null;

  if (bodyKey && headerKey && bodyKey !== headerKey) {
    throw new ValidationError(
      'Conflicting idempotencyKey in body and Idempotency-Key header'
    );
  }

  const idempotencyKey = bodyKey ?? headerKey;
  if (!idempotencyKey) {
    throw new ValidationError(
      'idempotencyKey is required (in request body or Idempotency-Key header)'
    );
  }

  return {
    fromAccountId,
    toAccountId,
    amount,
    currency,
    idempotencyKey,
  };
}

export function validatePaginationQuery(url: URL): PaginationParams {
  const rawLimit = url.searchParams.get('limit');
  let limit = DEFAULT_LIMIT;

  if (rawLimit !== null) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      throw new ValidationError(
        `limit must be an integer between 1 and ${MAX_LIMIT}`
      );
    }
    limit = parsed;
  }

  const rawCursor = url.searchParams.get('cursor');
  const params: PaginationParams = { limit };
  if (rawCursor !== null && rawCursor.length > 0) {
    params.cursor = rawCursor;
  }
  return params;
}
