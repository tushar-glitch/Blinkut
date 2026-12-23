import { createLogger, loadConfig } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import { AppModule } from './app.module.js';
import { providerConfigSchema } from './config.js';

const config = loadConfig(providerConfigSchema);
const logger = createLogger('payment-mock', { level: config.LOG_LEVEL });

const app = await createHttpApp(AppModule.forRoot(config), logger);
app.enableShutdownHooks();
await app.listen(config.PORT, '0.0.0.0');
