import { startTestPostgres } from '@blinkut/service-kit/testing';
import { createDatabase, type NotificationDb } from '../database/database.js';
import { migrateNotification } from '../database/migrations/index.js';

export interface TestDatabase {
  db: NotificationDb;
  stop: () => Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const postgres = await startTestPostgres();
  const db = createDatabase({ url: postgres.url, poolMax: 20 });
  await migrateNotification(db);
  return {
    db,
    stop: async () => {
      await db.destroy();
      await postgres.stop();
    },
  };
}
