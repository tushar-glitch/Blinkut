import { createDatabase as createPostgresDatabase } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import type { CatalogDatabase } from './schema.js';

export { DATABASE } from '@blinkut/service-kit';

export const CATALOG_SCHEMA = 'catalog';

export type CatalogDb = Kysely<CatalogDatabase>;

// The read model is rebuilt from inventory's events (versions guard every write), so it does not
// wait for disk on each commit.
export function createDatabase(options: { url: string; poolMax: number }): CatalogDb {
  return createPostgresDatabase<CatalogDatabase>({
    ...options,
    schema: CATALOG_SCHEMA,
    asyncCommit: true,
  });
}
