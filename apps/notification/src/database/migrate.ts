import { createLogger, loadConfig } from '@blinkut/platform';
import { notificationConfigSchema } from '../config.js';
import { createDatabase } from './database.js';
import { migrateNotification } from './migrations/index.js';

const config = loadConfig(notificationConfigSchema);
const logger = createLogger('notification-migrate', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });

try {
  await migrateNotification(db, logger);
} catch (error) {
  logger.error({ err: error }, 'migration failed');
  process.exitCode = 1;
} finally {
  await db.destroy();
}
