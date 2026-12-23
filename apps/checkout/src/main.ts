import { createLogger, loadConfig } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import { AppModule } from './app.module.js';
import { checkoutConfigSchema } from './config.js';
import { createDatabase } from './database/database.js';

const config = loadConfig(checkoutConfigSchema);
const logger = createLogger('checkout', { level: config.LOG_LEVEL });
const db = createDatabase({ url: config.DATABASE_URL, poolMax: config.DATABASE_POOL_MAX });

const app = await createHttpApp(AppModule.forRoot({ config, db }), logger, { rawBody: true });
await app.listen(config.PORT, '0.0.0.0');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    void app.close().finally(() => db.destroy());
  });
}
