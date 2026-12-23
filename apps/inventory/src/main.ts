import { createLogger, loadConfig } from '@blinkut/platform';
import { createRedis } from '@blinkut/service-kit';
import { createApp } from './app.js';
import { inventoryConfigSchema } from './config.js';
import { createDatabase } from './database/database.js';

const config = loadConfig(inventoryConfigSchema);
const logger = createLogger('inventory', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: config.DATABASE_POOL_MAX });

const redis = createRedis(config.REDIS_URL, logger);
// Not awaited: reserving works without Redis (the rate limit fails open) while it comes up.
void redis.connect().catch(() => undefined);

const app = await createApp(logger, { config, db, redis });
await app.listen(config.PORT, '0.0.0.0');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    void app.close().finally(() => Promise.all([db.destroy(), redis.close()]));
  });
}
