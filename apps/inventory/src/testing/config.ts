import { inventoryConfigSchema, type InventoryConfig } from '../config.js';

export const TEST_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256';
export const TEST_INTERNAL_TOKEN = 'test-internal-token-that-is-long-enough';

// Background loops are off: a test that needs one drives it directly.
export function testConfig(overrides: Record<string, string> = {}): InventoryConfig {
  return inventoryConfigSchema.parse({
    DATABASE_URL: 'postgres://unused@127.0.0.1:1/unused',
    JWT_SECRET: TEST_JWT_SECRET,
    INTERNAL_API_TOKEN: TEST_INTERNAL_TOKEN,
    ORDER_CONSUMER_ENABLED: 'false',
    RESERVATION_SWEEP_INTERVAL_MS: '0',
    OUTBOX_RELAY_INTERVAL_MS: '0',
    RESERVE_RATE_LIMIT_PER_SECOND: '100000',
    ...overrides,
  });
}
