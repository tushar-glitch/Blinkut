import { z } from 'zod';

const rate = z.coerce.number().min(0).max(1);

export const providerConfigSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(3004),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    PROVIDER_API_KEY: z.string().min(32),
    WEBHOOK_URL: z.url(),
    WEBHOOK_SECRET: z.string().min(1).default('whsec_aiopen_r2_test'),
    PAYMENT_FAILURE_RATE: rate.default(0.1),
    // The payment still settles; only the notification is lost, so the merchant must ask.
    WEBHOOK_DROP_RATE: rate.default(0.05),
    WEBHOOK_DUPLICATE_RATE: rate.default(0.1),
    SETTLE_DELAY_MIN_MS: z.coerce.number().int().nonnegative().default(200),
    SETTLE_DELAY_MAX_MS: z.coerce.number().int().nonnegative().default(3000),
  })
  .refine((c) => c.SETTLE_DELAY_MIN_MS <= c.SETTLE_DELAY_MAX_MS, {
    error: 'SETTLE_DELAY_MIN_MS must not exceed SETTLE_DELAY_MAX_MS',
  });

export const PROVIDER_CONFIG = Symbol('PROVIDER_CONFIG');

export type ProviderConfig = z.infer<typeof providerConfigSchema>;
