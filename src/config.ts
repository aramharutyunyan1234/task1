import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  port: number;
  databaseUrl: string;
  apiKeys: ReadonlySet<string>;
}

/**
 * Lightweight .env loader (no external dependencies).
 * Existing process.env values take precedence over .env file entries.
 */
export function loadDotEnv(envPath = path.resolve(process.cwd(), '.env')): void {
  if (!fs.existsSync(envPath)) {
    return;
  }
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const rawPort = env.PORT ?? '3000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT configuration: "${rawPort}"`);
  }

  const databaseUrl = (env.DATABASE_URL ?? '').trim();
  if (databaseUrl.length === 0) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const rawKeys = env.API_KEYS ?? '';
  const keys = rawKeys
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k.length > 0);

  if (keys.length === 0) {
    throw new Error(
      'API_KEYS environment variable must contain at least one non-empty key'
    );
  }

  return {
    port,
    databaseUrl,
    apiKeys: new Set(keys),
  };
}
