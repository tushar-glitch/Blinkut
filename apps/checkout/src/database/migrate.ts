import { createLogger, loadConfig } from '@blinkut/platform';
import { checkoutConfigSchema } from '../config.js';
import { createDatabase } from './database.js';
import { migrateCheckout } from './migrations/index.js';

const config = loadConfig(checkoutConfigSchema);
const logger = createLogger('checkout-migrate', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });

try {
  await migrateCheckout(db, logger);
} catch (error) {
  logger.error({ err: error }, 'migration failed');
  process.exitCode = 1;
} finally {
  await db.destroy();
}
