import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { createDatabase, type InventoryDb } from '../database/database.js';
import { migrateToLatest } from '../database/migrations/index.js';

export interface TestDatabase {
  db: InventoryDb;
  stop: () => Promise<void>;
}

// Same major version as production; correctness tests must never run against a lookalike.
export async function startTestDatabase(): Promise<TestDatabase> {
  // Durability off makes commits fast on Docker Desktop's slow fsync; locking and isolation are unchanged.
  const container = await new PostgreSqlContainer('postgres:19.0-alpine')
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'synchronous_commit=off'])
    .start();
  const db = createDatabase({ url: container.getConnectionUri(), poolMax: 20 });
  const { error } = await migrateToLatest(db);
  if (error) throw new Error('Test database migration failed', { cause: error });
  return {
    db,
    stop: async () => {
      await db.destroy();
      await container.stop();
    },
  };
}
