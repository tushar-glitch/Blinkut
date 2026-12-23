import { checkoutConfigSchema, type CheckoutConfig } from '../config.js';

export const TEST_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256';
export const TEST_INTERNAL_TOKEN = 'test-internal-token-that-is-long-enough';
export const TEST_PROVIDER_KEY = 'test-provider-key-that-is-long-enough';

// Background loops are off: a test that needs one drives it directly.
export function testConfig(overrides: Record<string, string> = {}): CheckoutConfig {
  return checkoutConfigSchema.parse({
    DATABASE_URL: 'postgres://unused@127.0.0.1:1/unused',
    JWT_SECRET: TEST_JWT_SECRET,
    INTERNAL_API_TOKEN: TEST_INTERNAL_TOKEN,
    PROVIDER_API_KEY: TEST_PROVIDER_KEY,
    OUTBOX_RELAY_INTERVAL_MS: '0',
    PAYMENT_SWEEP_INTERVAL_MS: '0',
    ...overrides,
  });
}
