import { catalogConfigSchema, type CatalogConfig } from '../config.js';

export function testConfig(overrides: Record<string, string> = {}): CatalogConfig {
  return catalogConfigSchema.parse({
    DATABASE_URL: 'postgres://unused@127.0.0.1:1/unused',
    PROJECTOR_ENABLED: 'false',
    ...overrides,
  });
}
