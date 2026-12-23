import { createDatabase as createPostgresDatabase } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import type { CatalogDatabase } from './schema.js';

export { DATABASE } from '@blinkut/service-kit';

export const CATALOG_SCHEMA = 'catalog';

export type CatalogDb = Kysely<CatalogDatabase>;

export function createDatabase(options: { url: string; poolMax: number }): CatalogDb {
  return createPostgresDatabase<CatalogDatabase>({ ...options, schema: CATALOG_SCHEMA });
}
