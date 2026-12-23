import { startTestPostgres } from '@blinkut/service-kit/testing';
import { createDatabase, type CheckoutDb } from '../database/database.js';
import { migrateCheckout } from '../database/migrations/index.js';

export interface TestDatabase {
  db: CheckoutDb;
  stop: () => Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const postgres = await startTestPostgres();
  const db = createDatabase({ url: postgres.url, poolMax: 20 });
  await migrateCheckout(db);
  return {
    db,
    stop: async () => {
      await db.destroy();
      await postgres.stop();
    },
  };
}
