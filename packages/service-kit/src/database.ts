import type { Logger } from '@blinkut/platform';
import { Kysely, PostgresDialect } from 'kysely';
import { Migrator, type Migration } from 'kysely/migration';
import pg from 'pg';

export const DATABASE = Symbol('DATABASE');

export interface DatabaseOptions {
  url: string;
  poolMax: number;
  schema: string;
}

// Each service owns one Postgres schema. Tables are schema-qualified in every query rather than
// relying on search_path, which connection poolers in transaction mode do not preserve.
export function createDatabase<DB>({ url, poolMax, schema }: DatabaseOptions): Kysely<DB> {
  const pool = new pg.Pool({ connectionString: url, max: poolMax });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }).withSchema(schema);
}

// An explicit registry instead of a folder scan: works identically on every OS and after bundling.
export async function migrateToLatest<DB>(
  db: Kysely<DB>,
  schema: string,
  migrations: Record<string, Migration>,
  logger?: Logger,
): Promise<void> {
  const { error, results = [] } = await new Migrator({
    db,
    provider: { getMigrations: () => Promise.resolve(migrations) },
    migrationTableSchema: schema,
  }).migrateToLatest();
  for (const result of results) {
    logger?.info({ migration: result.migrationName, status: result.status }, 'migration');
  }
  if (error) throw new Error('Database migration failed', { cause: error });
  logger?.info({ applied: results.length }, 'database is up to date');
}
