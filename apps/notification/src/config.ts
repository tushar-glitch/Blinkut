import { commaSeparatedSchema } from '@blinkut/platform';
import { z } from 'zod';

export const notificationConfigSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3005),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(5),
  KAFKA_BROKERS: commaSeparatedSchema.default(['localhost:19092']),
  CONSUMER_ENABLED: z.stringbool().default(true),
});

export type NotificationConfig = z.infer<typeof notificationConfigSchema>;
