import { commaSeparatedSchema } from '@blinkut/platform';
import { z } from 'zod';

export const inventoryConfigSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(20),
  RESERVATION_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  // How long checkout may hold a reservation before the sweeper takes it back; must comfortably
  // exceed checkout's payment timeout.
  RESERVATION_HOLD_SECONDS: z.coerce.number().int().positive().default(900),
  // 0 turns the sweeper off.
  RESERVATION_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(1000),
  JWT_SECRET: z.string().min(32),
  // Shared by the services that call inventory's /internal API.
  INTERNAL_API_TOKEN: z.string().min(32),
  ORDER_CONSUMER_ENABLED: z.stringbool().default(true),
  KAFKA_BROKERS: commaSeparatedSchema.default(['localhost:19092']),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).default('redis://localhost:6380'),
  // Where store locations live, for fulfilling from the nearest store.
  CATALOG_URL: z.url().default('http://localhost:3002'),
  // Spike protection on POST /api/cart/reserve: per-user rate, then a bounded waiting room.
  RESERVE_RATE_LIMIT_PER_SECOND: z.coerce.number().int().positive().default(5),
  // Below the pool size: writers of a hot product queue on its row lock anyway, and holds,
  // sweeps and saga events must still find a free connection.
  RESERVE_MAX_ACTIVE: z.coerce.number().int().positive().default(8),
  RESERVE_MAX_WAITING: z.coerce.number().int().nonnegative().default(2000),
  RESERVE_MAX_WAIT_MS: z.coerce.number().int().positive().default(1000),
  // 0 turns the relay off.
  OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().nonnegative().default(100),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  // Exposes POST /api/eval/setup, which resets stock and mints tokens for anyone who asks.
  EVAL_ENABLED: z.stringbool().default(false),
});

export const INVENTORY_CONFIG = Symbol('INVENTORY_CONFIG');

export type InventoryConfig = z.infer<typeof inventoryConfigSchema>;
