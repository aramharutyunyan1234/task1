import type { IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { UnauthorizedError } from '../domain/errors.js';

function constantTimeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Extracts and validates an API key from either:
 *   - Authorization: Bearer <key>
 *   - X-Api-Key: <key>
 */
export function authenticateRequest(
  req: IncomingMessage,
  validKeys: ReadonlySet<string>
): string {
  const authHeader = req.headers.authorization;
  const xApiKeyHeader = req.headers['x-api-key'];

  let candidate: string | null = null;

  if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match || !match[1]) {
      throw new UnauthorizedError('Invalid Authorization header format');
    }
    candidate = match[1].trim();
  } else if (
    typeof xApiKeyHeader === 'string' &&
    xApiKeyHeader.trim().length > 0
  ) {
    candidate = xApiKeyHeader.trim();
  }

  if (!candidate) {
    throw new UnauthorizedError('Missing API key');
  }

  for (const key of validKeys) {
    if (constantTimeMatch(candidate, key)) {
      return key;
    }
  }

  throw new UnauthorizedError('Invalid API key');
}
