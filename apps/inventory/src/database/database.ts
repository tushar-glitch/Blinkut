import { createDatabase as createPostgresDatabase } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import type { InventoryDatabase } from './schema.js';

export { DATABASE } from '@blinkut/service-kit';

export const INVENTORY_SCHEMA = 'inventory';

export type InventoryDb = Kysely<InventoryDatabase>;

export function createDatabase(options: { url: string; poolMax: number }): InventoryDb {
  return createPostgresDatabase<InventoryDatabase>({ ...options, schema: INVENTORY_SCHEMA });
}
