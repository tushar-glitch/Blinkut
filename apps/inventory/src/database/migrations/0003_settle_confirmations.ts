import { sql, type Kysely } from 'kysely';

// A confirmation is recorded first and moves the stock counters right after, so the hot stock
// row is never locked across a disk flush. Unsettled confirmations are what the sweeper finishes.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE inventory.reservations ADD COLUMN stock_settled boolean NOT NULL DEFAULT true
  `.execute(db);
  await sql`
    CREATE INDEX reservations_unsettled_idx ON inventory.reservations (updated_at)
    WHERE status = 'CONFIRMED' AND NOT stock_settled
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX inventory.reservations_unsettled_idx`.execute(db);
  await sql`ALTER TABLE inventory.reservations DROP COLUMN stock_settled`.execute(db);
}
