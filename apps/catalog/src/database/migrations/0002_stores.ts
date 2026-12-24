import { sql, type Kysely } from 'kysely';

// Dark-store locations: 100 stores around each of five cities, ids like blr-001. Reference data
// that would come from a store registry in production; seeded here so the nearest-store lookup
// has something real to search. Stores without a row (such as eval stores) are simply not found.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('catalog.stores')
    .addColumn('store_id', 'text', (col) => col.primaryKey())
    .addColumn('lat', 'double precision', (col) => col.notNull())
    .addColumn('lng', 'double precision', (col) => col.notNull())
    .execute();

  // Spread on a sunflower spiral up to ~15 km from the city centre: even coverage, no randomness.
  await sql`
    INSERT INTO catalog.stores (store_id, lat, lng)
    SELECT city.code || '-' || lpad(i::text, 3, '0'),
           city.lat + (0.135 * sqrt(i / 100.0)) * sin(i * 2.39996),
           city.lng + (0.135 * sqrt(i / 100.0)) * cos(i * 2.39996) / cos(radians(city.lat))
    FROM (VALUES ('blr', 12.9716, 77.5946), ('bom', 19.0760, 72.8777), ('del', 28.6139, 77.2090),
                 ('hyd', 17.3850, 78.4867), ('maa', 13.0827, 80.2707)) AS city(code, lat, lng)
    CROSS JOIN generate_series(1, 100) AS i
  `.execute(db);

  await db.schema
    .createIndex('store_products_in_stock_idx')
    .on('catalog.store_products')
    .columns(['product_id', 'store_id'])
    .where(sql.ref('available'), '>', 0)
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('catalog.store_products_in_stock_idx').execute();
  await db.schema.dropTable('catalog.stores').execute();
}
