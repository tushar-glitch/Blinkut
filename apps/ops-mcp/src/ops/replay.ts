import type pg from 'pg';

const SCHEMAS = ['inventory', 'checkout'] as const;
export type OutboxSchema = (typeof SCHEMAS)[number];

export function isOutboxSchema(value: string): value is OutboxSchema {
  return (SCHEMAS as readonly string[]).includes(value);
}

// Replays history from the outbox itself, which keeps every event: rows go back to unpublished and
// the relay sends them again, in order. Consumers apply only newer aggregate versions, so a replay
// never moves anything backwards.
export async function replayOutbox(
  db: pg.Pool,
  schema: OutboxSchema,
  fromPosition: number,
): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE ${schema}.outbox SET published_at = NULL WHERE position >= $1 AND published_at IS NOT NULL`,
    [fromPosition],
  );
  return rowCount ?? 0;
}

// Rebuilds the catalog's read model from scratch: empty it, then replay all of inventory's events.
export async function rebuildCatalog(db: pg.Pool): Promise<number> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('TRUNCATE catalog.store_products');
    const { rowCount } = await client.query(
      'UPDATE inventory.outbox SET published_at = NULL WHERE published_at IS NOT NULL',
    );
    await client.query('COMMIT');
    return rowCount ?? 0;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
