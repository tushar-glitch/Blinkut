import { sql, type Kysely } from 'kysely';

// Holds now expire too (as a lease), so the sweeper's index covers both live states.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX inventory.reservations_expiry_idx`.execute(db);
  await sql`
    CREATE INDEX reservations_expiry_idx ON inventory.reservations (expires_at)
    WHERE status IN ('ACTIVE', 'HELD')
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX inventory.reservations_expiry_idx`.execute(db);
  await sql`
    CREATE INDEX reservations_expiry_idx ON inventory.reservations (expires_at) WHERE status = 'ACTIVE'
  `.execute(db);
}
