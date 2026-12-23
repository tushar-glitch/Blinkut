import { createLogger, loadConfig } from '@blinkut/platform';
import { inventoryConfigSchema } from '../config.js';
import { createDatabase } from './database.js';
import { migrateInventory } from './migrations/index.js';

const config = loadConfig(inventoryConfigSchema);
const logger = createLogger('inventory-migrate', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });

try {
  await migrateInventory(db, logger);
} catch (error) {
  logger.error({ err: error }, 'migration failed');
  process.exitCode = 1;
} finally {
  await db.destroy();
}
