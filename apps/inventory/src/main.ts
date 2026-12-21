import { createLogger, loadConfig } from '@blinkut/platform';
import { createApp } from './app.js';
import { inventoryConfigSchema } from './config.js';

const config = loadConfig(inventoryConfigSchema);
const logger = createLogger('inventory', { level: config.LOG_LEVEL });

const app = await createApp(logger);
await app.listen(config.PORT, '0.0.0.0');
