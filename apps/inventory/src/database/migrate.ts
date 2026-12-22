import { createLogger, loadConfig } from '@blinkut/platform';
import { inventoryConfigSchema } from '../config.js';
import { createDatabase } from './database.js';
import { migrateToLatest } from './migrations/index.js';

const config = loadConfig(inventoryConfigSchema);
const logger = createLogger('inventory-migrate', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });

const { error, results = [] } = await migrateToLatest(db);
for (const result of results) {
  logger.info({ migration: result.migrationName, status: result.status }, 'migration');
}
await db.destroy();

if (error) {
  logger.error({ err: error }, 'migration failed');
  process.exitCode = 1;
} else {
  logger.info({ applied: results.length }, 'database is up to date');
}
