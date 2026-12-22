import type { Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationResultSet } from 'kysely/migration';
import { INVENTORY_SCHEMA } from '../database.js';
import * as initial from './0001_initial.js';

// An explicit registry instead of a folder scan: works identically on every OS and after bundling.
const migrations: Record<string, Migration> = {
  '0001_initial': initial,
};

export function migrateToLatest<DB>(db: Kysely<DB>): Promise<MigrationResultSet> {
  return new Migrator({
    db,
    provider: { getMigrations: () => Promise.resolve(migrations) },
    migrationTableSchema: INVENTORY_SCHEMA,
  }).migrateToLatest();
}
