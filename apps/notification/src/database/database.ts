import { createDatabase as createPostgresDatabase } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import type { NotificationDatabase } from './schema.js';

export { DATABASE } from '@blinkut/service-kit';

export const NOTIFICATION_SCHEMA = 'notification';

export type NotificationDb = Kysely<NotificationDatabase>;

export function createDatabase(options: { url: string; poolMax: number }): NotificationDb {
  return createPostgresDatabase<NotificationDatabase>({ ...options, schema: NOTIFICATION_SCHEMA });
}
