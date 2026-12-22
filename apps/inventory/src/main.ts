import { createLogger, loadConfig } from '@blinkut/platform';
import { createApp } from './app.js';
import { inventoryConfigSchema } from './config.js';
import { createDatabase } from './database/database.js';

const config = loadConfig(inventoryConfigSchema);
const logger = createLogger('inventory', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: config.DATABASE_POOL_MAX });

const app = await createApp(logger, { config, db });
await app.listen(config.PORT, '0.0.0.0');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    void app.close().finally(() => db.destroy());
  });
}
