import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { reserveNearestResponseSchema } from '@blinkut/contracts';
import { createLogger, issueAccessToken } from '@blinkut/platform';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { startTestRedis, type TestRedis } from '@blinkut/service-kit/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { TEST_JWT_SECRET, testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';

describe('POST /api/cart/reserve-nearest', () => {
  let testDb: TestDatabase;
  let testRedis: TestRedis;
  let app: NestFastifyApplication;
  let catalog: Server;
  let token: string;
  // What the catalog answers next: the stores it believes have stock, nearest first.
  let nearest: { store_id: string; distance_km: number; available: number }[] = [];
  let catalogUp = true;

  beforeAll(async () => {
    catalog = createServer((_req, res) => {
      if (!catalogUp) {
        res.writeHead(500).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ product_id: 'product-1', stores: nearest }));
    });
    await new Promise<void>((ready) => catalog.listen(0, '127.0.0.1', ready));
    const port = (catalog.address() as AddressInfo).port;

    testRedis = await startTestRedis();
    testDb = await startTestDatabase();
    app = await createApp(createLogger('inventory', { level: 'silent' }), {
      config: testConfig({ CATALOG_URL: `http://127.0.0.1:${String(port)}` }),
      db: testDb.db,
      redis: testRedis.redis,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    token = await issueAccessToken(TEST_JWT_SECRET, 'user-1', 60);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await testRedis.stop();
    await testDb.stop();
    await new Promise((done) => catalog.close(done));
  });

  async function seedStore(available: number): Promise<string> {
    const storeId = `store-${randomUUID()}`;
    await testDb.db
      .insertInto('stock_items')
      .values({
        store_id: storeId,
        product_id: 'product-1',
        available,
        unit_price_minor: 100,
        updated_at: new Date(),
      })
      .execute();
    return storeId;
  }

  function reserveNearest(qty = 1) {
    return app.inject({
      method: 'POST',
      url: '/api/cart/reserve-nearest',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ product_id: 'product-1', qty, lat: 12.97, lng: 77.59 }),
    });
  }

  it('reserves at the nearest store whose stock inventory confirms, skipping a stale one', async () => {
    const stale = await seedStore(0);
    const next = await seedStore(4);
    nearest = [
      { store_id: stale, distance_km: 0.8, available: 3 },
      { store_id: next, distance_km: 2.1, available: 4 },
    ];

    const res = await reserveNearest(2);

    expect(res.statusCode).toBe(201);
    expect(reserveNearestResponseSchema.parse(res.json())).toMatchObject({
      store_id: next,
      distance_km: 2.1,
    });
    const stock = await testDb.db
      .selectFrom('stock_items')
      .select('available')
      .where('store_id', '=', next)
      .executeTakeFirstOrThrow();
    expect(stock.available).toBe(2);
  });

  it('answers 409 when no nearby store has enough, and 503 when the lookup is down', async () => {
    nearest = [{ store_id: await seedStore(1), distance_km: 1, available: 1 }];
    expect((await reserveNearest(2)).statusCode).toBe(409);

    catalogUp = false;
    const down = await reserveNearest();
    catalogUp = true;
    expect(down.statusCode).toBe(503);
    expect(down.headers['retry-after']).toBe('1');
  });
});
