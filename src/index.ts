import { Pool } from 'pg';
import { loadConfig, loadDotEnv } from './config.js';
import { runMigrations } from './db/migrate.js';
import { PostgresLedgerRepository } from './db/postgresLedgerRepository.js';
import { LedgerService } from './domain/ledgerService.js';
import { createAppServer } from './routes/server.js';

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();

  const pool = new Pool({
    connectionString: config.databaseUrl,
  });

  await runMigrations(pool);

  const repository = new PostgresLedgerRepository(pool);
  const service = new LedgerService(repository);
  const server = createAppServer(service, config);

  server.listen(config.port, () => {
    console.log(
      `[ledger-service] Listening on http://localhost:${config.port}`
    );
  });

  const shutdown = (signal: string) => {
    console.log(`[ledger-service] Received ${signal}, shutting down...`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[ledger-service] Fatal startup error:', err);
  process.exit(1);
});
