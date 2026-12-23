import { storeProductsResponseSchema } from '@blinkut/contracts';
import { createLogger } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';

describe('GET /api/stores/:storeId/products', () => {
  let testDb: TestDatabase;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    app = await createHttpApp(
      AppModule.forRoot({ config: testConfig(), db: testDb.db }),
      createLogger('catalog', { level: 'silent' }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await testDb.stop();
  });

  it("lists the store's products from the read model", async () => {
    const updatedAt = new Date('2026-12-01T00:00:00.000Z');
    await testDb.db
      .insertInto('store_products')
      .values([
        {
          store_id: 's1',
          product_id: 'p2',
          available: 0,
          reserved: 3,
          version: 4,
          updated_at: updatedAt,
        },
        {
          store_id: 's1',
          product_id: 'p1',
          available: 8,
          reserved: 2,
          version: 9,
          updated_at: updatedAt,
        },
        {
          store_id: 's2',
          product_id: 'p1',
          available: 1,
          reserved: 0,
          version: 1,
          updated_at: updatedAt,
        },
      ])
      .execute();

    const res = await app.inject({ method: 'GET', url: '/api/stores/s1/products' });

    expect(res.statusCode).toBe(200);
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
});
