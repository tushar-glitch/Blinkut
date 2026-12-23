import { createDatabase as createPostgresDatabase } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import type { CheckoutDatabase } from './schema.js';

export { DATABASE } from '@blinkut/service-kit';

export const CHECKOUT_SCHEMA = 'checkout';

export type CheckoutDb = Kysely<CheckoutDatabase>;

export function createDatabase(options: { url: string; poolMax: number }): CheckoutDb {
  return createPostgresDatabase<CheckoutDatabase>({ ...options, schema: CHECKOUT_SCHEMA });
}
