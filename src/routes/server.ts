import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AppConfig } from '../config.js';
import { AppError, NotFoundError } from '../domain/errors.js';
import type { LedgerService } from '../domain/ledgerService.js';
import { authenticateRequest } from './auth.js';
import {
  readJsonBody,
  validateCreateAccountBody,
  validateCreateTransferBody,
  validateDepositBody,
  validatePaginationQuery,
} from './validation.js';

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

function handleError(res: ServerResponse, err: unknown): void {
  if (err instanceof AppError) {
    sendJson(res, err.statusCode, {
      error: {
        code: err.code,
        message: err.message,
      },
    });
    return;
  }

  console.error('[ledger-service] Unhandled error:', err);
  sendJson(res, 500, {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected internal error occurred',
    },
  });
}

export function createAppServer(
  service: LedgerService,
  config: Pick<AppConfig, 'apiKeys'>
): http.Server {
  return http.createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const method = (req.method ?? 'GET').toUpperCase();
        const url = new URL(req.url ?? '/', 'http://localhost');
        const pathname = url.pathname;

        // 1. Public health check
        if (method === 'GET' && pathname === '/health') {
          sendJson(res, 200, { status: 'ok' });
          return;
        }

        // 2. Authenticate all account and transfer routes
        const apiKey = authenticateRequest(req, config.apiKeys);

        // 3. Accounts routes
        if (method === 'POST' && pathname === '/accounts') {
          const body = await readJsonBody(req);
          const input = validateCreateAccountBody(body);
          const account = await service.createAccount(input);
          sendJson(res, 201, account);
          return;
        }

        if (method === 'GET' && pathname === '/accounts') {
          const pagination = validatePaginationQuery(url);
          const result = await service.listAccounts(pagination);
          sendJson(res, 200, result);
          return;
        }

        const accountTransfersMatch = /^\/accounts\/([^/]+)\/transfers$/.exec(
          pathname
        );
        if (method === 'GET' && accountTransfersMatch?.[1]) {
          const accountId = decodeURIComponent(accountTransfersMatch[1]);
          const pagination = validatePaginationQuery(url);
          const result = await service.listAccountTransfers(
            accountId,
            pagination
          );
          sendJson(res, 200, result);
          return;
        }

        const accountDepositMatch = /^\/accounts\/([^/]+)\/deposits$/.exec(
          pathname
        );
        if (method === 'POST' && accountDepositMatch?.[1]) {
          const accountId = decodeURIComponent(accountDepositMatch[1]);
          const body = await readJsonBody(req);
          const input = validateDepositBody(accountId, body);
          const updated = await service.deposit(input);
          sendJson(res, 200, updated);
          return;
        }

        const accountByIdMatch = /^\/accounts\/([^/]+)$/.exec(pathname);
        if (method === 'GET' && accountByIdMatch?.[1]) {
          const accountId = decodeURIComponent(accountByIdMatch[1]);
          const account = await service.getAccount(accountId);
          sendJson(res, 200, account);
          return;
        }

        // 4. Transfers routes
        if (method === 'POST' && pathname === '/transfers') {
          const body = await readJsonBody(req);
          const input = validateCreateTransferBody(
            body,
            req.headers['idempotency-key']
          );
          const result = await service.createTransfer(input, apiKey);
          sendJson(
            res,
            result.idempotentReplay ? 200 : 201,
            result.transfer
          );
          return;
        }

        const transferByIdMatch = /^\/transfers\/([^/]+)$/.exec(pathname);
        if (method === 'GET' && transferByIdMatch?.[1]) {
          const transferId = decodeURIComponent(transferByIdMatch[1]);
          const transfer = await service.getTransfer(transferId);
          sendJson(res, 200, transfer);
          return;
        }

        throw new NotFoundError(`Route ${method} ${pathname} not found`);
      } catch (err) {
        handleError(res, err);
      }
    }
  );
}
