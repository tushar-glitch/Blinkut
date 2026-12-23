import { createLogger, loadConfig } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import { AppModule } from './app.module.js';
import { createRedis } from './cache/redis.js';
import { catalogConfigSchema } from './config.js';
import { createDatabase } from './database/database.js';

const config = loadConfig(catalogConfigSchema);
const logger = createLogger('catalog', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: config.DATABASE_POOL_MAX });

const redis = createRedis(config.REDIS_URL, logger);
// Not awaited: the service starts and serves from Postgres while Redis is still coming up.
void redis.connect().catch(() => undefined);

const app = await createHttpApp(AppModule.forRoot({ config, db, redis }), logger);
await app.listen(config.PORT, '0.0.0.0');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    void app.close().finally(() => Promise.all([db.destroy(), redis.close()]));
  });
}
