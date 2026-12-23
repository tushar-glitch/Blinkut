import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE SCHEMA IF NOT EXISTS catalog`.execute(db);

  // One row per store-product: the latest stock snapshot seen, and the inventory version it came
  // from. Projecting only newer versions makes redelivered and out-of-order events harmless.
  await db.schema
    .createTable('catalog.store_products')
    .addColumn('store_id', 'text', (col) => col.notNull())
    .addColumn('product_id', 'text', (col) => col.notNull())
    .addColumn('available', 'integer', (col) => col.notNull().check(sql`available >= 0`))
    .addColumn('reserved', 'integer', (col) => col.notNull().check(sql`reserved >= 0`))
    .addColumn('version', 'integer', (col) => col.notNull().check(sql`version > 0`))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('store_products_pkey', ['store_id', 'product_id'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('catalog.store_products').execute();
}
