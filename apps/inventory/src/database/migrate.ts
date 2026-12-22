import { createLogger, loadConfig } from '@blinkut/platform';
import { Migrator } from 'kysely/migration';
import { inventoryConfigSchema } from '../config.js';
import { createDatabase, INVENTORY_SCHEMA } from './database.js';
import { migrationProvider } from './migrations/index.js';

const config = loadConfig(inventoryConfigSchema);
const logger = createLogger('inventory-migrate', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });

const migrator = new Migrator({
  db,
  provider: migrationProvider,
  migrationTableSchema: INVENTORY_SCHEMA,
});

const { error, results = [] } = await migrator.migrateToLatest();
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
