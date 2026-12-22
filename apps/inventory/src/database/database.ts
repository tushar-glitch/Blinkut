import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { InventoryDatabase } from './schema.js';

export const INVENTORY_SCHEMA = 'inventory';
export const DATABASE = Symbol('DATABASE');

export type InventoryDb = Kysely<InventoryDatabase>;

export interface DatabaseOptions {
  url: string;
  poolMax: number;
}

// Tables are schema-qualified in every query rather than relying on search_path, which
// connection poolers in transaction mode do not preserve.
export function createDatabase(options: DatabaseOptions): Kysely<InventoryDatabase> {
  const pool = new pg.Pool({ connectionString: options.url, max: options.poolMax });
  return new Kysely<InventoryDatabase>({ dialect: new PostgresDialect({ pool }) }).withSchema(
    INVENTORY_SCHEMA,
  );
}
