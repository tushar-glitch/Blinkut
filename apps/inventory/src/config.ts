import { z } from 'zod';

export const inventoryConfigSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  RESERVATION_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  // 0 turns the sweeper off.
  RESERVATION_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(1000),
  JWT_SECRET: z.string().min(32),
  KAFKA_BROKERS: z
    .string()
    .default('localhost:19092')
    .transform((value) => value.split(',').map((broker) => broker.trim())),
  // 0 turns the relay off.
  OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().nonnegative().default(100),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  // Exposes POST /api/eval/setup, which resets stock and mints tokens for anyone who asks.
  EVAL_ENABLED: z.stringbool().default(false),
});

export const INVENTORY_CONFIG = Symbol('INVENTORY_CONFIG');

export type InventoryConfig = z.infer<typeof inventoryConfigSchema>;
