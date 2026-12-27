import type { Logger } from '@blinkut/platform';
import { migrateToLatest } from '@blinkut/service-kit';
import type { Kysely } from 'kysely';
import { INVENTORY_SCHEMA } from '../database.js';
import * as initial from './0001_initial.js';
import * as holdLease from './0002_hold_lease.js';
import * as settleConfirmations from './0003_settle_confirmations.js';

export function migrateInventory<DB>(db: Kysely<DB>, logger?: Logger): Promise<void> {
  return migrateToLatest(
    db,
    INVENTORY_SCHEMA,
    {
      '0001_initial': initial,
      '0002_hold_lease': holdLease,
      '0003_settle_confirmations': settleConfirmations,
    },
    logger,
  );
}
