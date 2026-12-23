import { commaSeparatedSchema } from '@blinkut/platform';
import { z } from 'zod';

export const checkoutConfigSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3003),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  JWT_SECRET: z.string().min(32),
  INVENTORY_URL: z.url().default('http://localhost:3001'),
  INTERNAL_API_TOKEN: z.string().min(32),
  PAYMENT_PROVIDER_URL: z.url().default('http://localhost:3004'),
  PROVIDER_API_KEY: z.string().min(32),
  WEBHOOK_SECRET: z.string().min(1).default('whsec_aiopen_r2_test'),
  // Per call to inventory or the provider; a slow dependency becomes a fast 503, not a pile-up.
  DEPENDENCY_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  KAFKA_BROKERS: commaSeparatedSchema.default(['localhost:19092']),
  // 0 turns the relay off.
  OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().nonnegative().default(100),
  // Unpaid this long, an order is checked with the provider and failed if still not paid. Must be
  // well inside inventory's RESERVATION_HOLD_SECONDS.
  PAYMENT_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(120),
  // A payment confirmed later than this is refunded: inventory's hold may be gone by then.
  CONFIRM_DEADLINE_SECONDS: z.coerce.number().int().positive().default(600),
  // 0 turns the sweeper off.
  PAYMENT_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(1000),
});

export const CHECKOUT_CONFIG = Symbol('CHECKOUT_CONFIG');

export type CheckoutConfig = z.infer<typeof checkoutConfigSchema>;
