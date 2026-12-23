import { commaSeparatedSchema } from '@blinkut/platform';
import { z } from 'zod';

export const catalogConfigSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3002),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  KAFKA_BROKERS: commaSeparatedSchema.default(['localhost:19092']),
  PROJECTOR_ENABLED: z.stringbool().default(true),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).default('redis://localhost:6379'),
  CATALOG_CACHE_TTL_MS: z.coerce.number().int().positive().default(2000),
});

export const CATALOG_CONFIG = Symbol('CATALOG_CONFIG');

export type CatalogConfig = z.infer<typeof catalogConfigSchema>;
