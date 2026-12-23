import { startTestPostgres } from '@blinkut/service-kit/testing';
import { createDatabase, type CatalogDb } from '../database/database.js';
import { migrateCatalog } from '../database/migrations/index.js';

export interface TestDatabase {
  db: CatalogDb;
  stop: () => Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const postgres = await startTestPostgres();
  const db = createDatabase({ url: postgres.url, poolMax: 20 });
  await migrateCatalog(db);
  return {
    db,
    stop: async () => {
      await db.destroy();
      await postgres.stop();
    },
  };
}
