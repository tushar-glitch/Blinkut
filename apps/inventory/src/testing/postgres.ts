import { startTestPostgres } from '@blinkut/service-kit/testing';
import { createDatabase, type InventoryDb } from '../database/database.js';
import { migrateInventory } from '../database/migrations/index.js';

export interface TestDatabase {
  db: InventoryDb;
  stop: () => Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const postgres = await startTestPostgres();
  const db = createDatabase({ url: postgres.url, poolMax: 20 });
  await migrateInventory(db);
  return {
    db,
    stop: async () => {
      await db.destroy();
      await postgres.stop();
    },
  };
}
