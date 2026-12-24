import { createLogger, loadConfig } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import { AppModule } from './app.module.js';
import { notificationConfigSchema } from './config.js';
import { createDatabase } from './database/database.js';

const config = loadConfig(notificationConfigSchema);
const logger = createLogger('notification', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: config.DATABASE_POOL_MAX });

// HTTP only serves /health and /metrics; the work comes from Kafka.
const app = await createHttpApp(AppModule.forRoot({ config, db }), logger);
await app.listen(config.PORT, '0.0.0.0');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    void app.close().finally(() => db.destroy());
  });
}
