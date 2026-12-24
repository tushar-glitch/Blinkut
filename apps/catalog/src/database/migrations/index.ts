import type { Logger } from '@blinkut/platform';
import { migrateToLatest } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import { CATALOG_SCHEMA } from '../database.js';
import * as initial from './0001_initial.js';
import * as stores from './0002_stores.js';

export function migrateCatalog<DB>(db: Kysely<DB>, logger?: Logger): Promise<void> {
  return migrateToLatest(
    db,
    CATALOG_SCHEMA,
    { '0001_initial': initial, '0002_stores': stores },
    logger,
  );
}
