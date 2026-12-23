import { createLogger, loadConfig } from '@blinkut/platform';
import { catalogConfigSchema } from '../config.js';
import { createDatabase } from './database.js';
import { migrateCatalog } from './migrations/index.js';

const config = loadConfig(catalogConfigSchema);
const logger = createLogger('catalog-migrate', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });

try {
  await migrateCatalog(db, logger);
} catch (error) {
  logger.error({ err: error }, 'migration failed');
  process.exitCode = 1;
} finally {
  await db.destroy();
}
