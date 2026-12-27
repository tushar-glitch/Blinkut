import { createDatabase as createPostgresDatabase } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import type { NotificationDatabase } from './schema.js';

export { DATABASE } from '@blinkut/service-kit';

export const NOTIFICATION_SCHEMA = 'notification';

export type NotificationDb = Kysely<NotificationDatabase>;

// A delivery record only dedupes sends; losing the last fraction of a second of them in a crash
// is harmless, so commits do not wait for disk.
export function createDatabase(options: { url: string; poolMax: number }): NotificationDb {
  return createPostgresDatabase<NotificationDatabase>({
    ...options,
    schema: NOTIFICATION_SCHEMA,
    asyncCommit: true,
  });
}
