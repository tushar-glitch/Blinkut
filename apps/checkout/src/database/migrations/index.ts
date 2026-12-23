import type { Logger } from '@blinkut/platform';
import { migrateToLatest } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import { CHECKOUT_SCHEMA } from '../database.js';
import * as initial from './0001_initial.js';

export function migrateCheckout<DB>(db: Kysely<DB>, logger?: Logger): Promise<void> {
  return migrateToLatest(db, CHECKOUT_SCHEMA, { '0001_initial': initial }, logger);
}
