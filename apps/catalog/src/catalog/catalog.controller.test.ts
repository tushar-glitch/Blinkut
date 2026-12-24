import { nearestStoresResponseSchema, storeProductsResponseSchema } from '@blinkut/contracts';
import { createLogger } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import { startTestRedis, type TestRedis } from '@blinkut/service-kit/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { StockProjector } from '../projection/stock-projector.js';
import { testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';

const updatedAt = new Date('2026-12-01T00:00:00.000Z');

describe('GET /api/stores/:storeId/products', () => {
  let testDb: TestDatabase;
  let testRedis: TestRedis;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    [testDb, testRedis] = await Promise.all([startTestDatabase(), startTestRedis()]);
    app = await createHttpApp(
      AppModule.forRoot({ config: testConfig(), db: testDb.db, redis: testRedis.redis }),
      createLogger('catalog', { level: 'silent' }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await Promise.all([testDb.stop(), testRedis.stop()]);
  });

  function seed(storeId: string, productId: string, available: number, version = 1) {
    return testDb.db
      .insertInto('store_products')
      .values({
        store_id: storeId,
        product_id: productId,
        available,
        reserved: 0,
        version,
        updated_at: updatedAt,
      })
      .execute();
  }

  function setAvailable(storeId: string, available: number) {
    return testDb.db
      .updateTable('store_products')
      .set({ available })
      .where('store_id', '=', storeId)
      .execute();
  }

  async function availableAt(storeId: string): Promise<number | undefined> {
    const res = await app.inject({ method: 'GET', url: `/api/stores/${storeId}/products` });
    return storeProductsResponseSchema.parse(res.json()).products[0]?.available;
  }

  it("lists the store's products from the read model", async () => {
    await seed('s1', 'p2', 0);
    await seed('s1', 'p1', 8);
    await seed('s2', 'p1', 1);

    const res = await app.inject({ method: 'GET', url: '/api/stores/s1/products' });

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=1');
    expect(storeProductsResponseSchema.parse(res.json())).toEqual({
      store_id: 's1',
      products: [
        { product_id: 'p1', available: 8, in_stock: true, updated_at: updatedAt.toISOString() },
        { product_id: 'p2', available: 0, in_stock: false, updated_at: updatedAt.toISOString() },
      ],
    });
  });

  it('returns an empty list for a store it has not seen', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/stores/unknown/products' });
    expect(res.json()).toEqual({ store_id: 'unknown', products: [] });
  });

  it('serves repeat reads from the cache until the projector invalidates the store', async () => {
    await seed('s3', 'p1', 5);
    expect(await availableAt('s3')).toBe(5);

    await setAvailable('s3', 4);
    expect(await availableAt('s3')).toBe(5);

    const event = {
      eventId: '0193f0a2-7c1e-7b3a-9f4d-2a6b8c1d3e5f',
      eventType: 'inventory.stock-adjusted',
      schemaVersion: 1,
      occurredAt: updatedAt.toISOString(),
      producer: 'inventory',
      correlationId: 'corr',
      aggregateId: 's3:p1',
      aggregateVersion: 2,
      payload: {
        storeId: 's3',
        productId: 'p1',
        stock: { available: 3, reserved: 0 },
        reason: 'RESTOCKED',
      },
    };
    await app.get(StockProjector).handle(Buffer.from(JSON.stringify(event)));

    expect(await availableAt('s3')).toBe(3);
  });

  it('finds the nearest seeded stores that have the product in stock', async () => {
    // blr-001 sits next to the Bengaluru centre, blr-100 at the edge; blr-002 is sold out.
    await seed('blr-001', 'mango', 3);
    await seed('blr-002', 'mango', 0);
    await seed('blr-100', 'mango', 7);
    await seed('del-001', 'mango', 9);

    const res = await app.inject({
      method: 'GET',
      url: '/api/products/mango/nearest-stores?lat=12.9716&lng=77.5946&limit=2',
    });

    const body = nearestStoresResponseSchema.parse(res.json());
    expect(body.stores.map((store) => store.store_id)).toEqual(['blr-001', 'blr-100']);
    expect(body.stores[0]?.distance_km).toBeLessThan(2);
    expect(body.stores[1]?.distance_km).toBeGreaterThan(10);
  });

  it('rejects coordinates that are not on the globe', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/products/mango/nearest-stores?lat=91&lng=0',
    });
    expect(res.statusCode).toBe(400);
  });

  it('keeps answering from Postgres when Redis is gone', async () => {
    await seed('s4', 'p1', 2);
    await testRedis.redis.close();

    expect(await availableAt('s4')).toBe(2);
  });
});
