import { randomUUID } from 'node:crypto';
import { evalSetupResponseSchema, inventoryEventSchema } from '@blinkut/contracts';
import { createLogger, verifyAccessToken } from '@blinkut/platform';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { startTestRedis, type TestRedis } from '@blinkut/service-kit/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { TEST_JWT_SECRET as JWT_SECRET, testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';

describe('POST /api/eval/setup', () => {
  let testDb: TestDatabase;
  let app: NestFastifyApplication;

  let testRedis: TestRedis;

  beforeAll(async () => {
    testRedis = await startTestRedis();
    testDb = await startTestDatabase();
    const config = testConfig({ EVAL_ENABLED: 'true' });
    app = await createApp(createLogger('inventory', { level: 'silent' }), {
      config,
      db: testDb.db,
      redis: testRedis.redis,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await testRedis.stop();
    await testDb.stop();
  });

  function setup(storeId: string, stock: number, users: number) {
    return app.inject({
      method: 'POST',
      url: '/api/eval/setup',
      payload: { store_id: storeId, product_id: 'product-1', stock, users },
    });
  }

  function reserve(storeId: string, token: string) {
    return app.inject({
      method: 'POST',
      url: '/api/cart/reserve',
      headers: { authorization: `Bearer ${token}` },
      payload: { store_id: storeId, product_id: 'product-1' },
    });
  }

  function stockOf(storeId: string) {
    return testDb.db
      .selectFrom('stock_items')
      .select(['available', 'reserved', 'version'])
      .where('store_id', '=', storeId)
      .executeTakeFirstOrThrow();
  }

  it('seeds stock, emits the event and returns users whose tokens work', async () => {
    const storeId = `store-${randomUUID()}`;

    const res = await setup(storeId, 2, 3);

    expect(res.statusCode).toBe(200);
    const { users } = evalSetupResponseSchema.parse(res.json());
    expect(new Set(users.map((user) => user.id)).size).toBe(3);
    for (const user of users) {
      expect(await verifyAccessToken(JWT_SECRET, user.token)).toBe(user.id);
    }
    expect(await stockOf(storeId)).toEqual({ available: 2, reserved: 0, version: 1 });

    const [event] = await testDb.db
      .selectFrom('outbox')
      .select('envelope')
      .where('message_key', '=', `${storeId}:product-1`)
      .execute();
    expect(inventoryEventSchema.parse(event?.envelope)).toMatchObject({
      eventType: 'inventory.stock-adjusted',
      aggregateVersion: 1,
      payload: { stock: { available: 2, reserved: 0 }, reason: 'SEEDED' },
    });

    const [first, second, third] = users;
    expect((await reserve(storeId, first?.token ?? '')).statusCode).toBe(201);
    expect((await reserve(storeId, second?.token ?? '')).statusCode).toBe(201);
    expect((await reserve(storeId, third?.token ?? '')).statusCode).toBe(409);
  });

  it('resets a product on re-run and cancels its open reservations', async () => {
    const storeId = `store-${randomUUID()}`;
    const { users } = evalSetupResponseSchema.parse((await setup(storeId, 5, 1)).json());
    await reserve(storeId, users[0]?.token ?? '');

    expect((await setup(storeId, 10, 1)).statusCode).toBe(200);

    expect(await stockOf(storeId)).toEqual({ available: 10, reserved: 0, version: 3 });
    const reservations = await testDb.db
      .selectFrom('reservations')
      .select(['status', 'release_reason'])
      .where('store_id', '=', storeId)
      .execute();
    expect(reservations).toEqual([{ status: 'RELEASED', release_reason: 'CANCELLED' }]);
  });

  it('reports where every unit is, adding up to the seeded stock', async () => {
    const storeId = `store-${randomUUID()}`;
    const { users } = evalSetupResponseSchema.parse((await setup(storeId, 4, 1)).json());
    await reserve(storeId, users[0]?.token ?? '');

    const res = await app.inject({
      method: 'GET',
      url: `/api/eval/inventory/${storeId}/product-1`,
    });

    expect(res.json()).toEqual({ available: 3, reserved: 1, sold: 0 });
  });

  it('rejects an invalid request', async () => {
    const res = await setup('store-x', -1, 0);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
