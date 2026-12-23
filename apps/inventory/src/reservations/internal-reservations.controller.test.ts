import { randomUUID } from 'node:crypto';
import { holdReservationResponseSchema } from '@blinkut/contracts';
import { createLogger } from '@blinkut/platform';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { startTestRedis, type TestRedis } from '@blinkut/service-kit/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { TEST_INTERNAL_TOKEN, testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import { ReservationService } from './reservation.service.js';

describe('POST /internal/reservations/:id/hold', () => {
  let testDb: TestDatabase;
  let app: NestFastifyApplication;
  let reservationId: string;

  let testRedis: TestRedis;

  beforeAll(async () => {
    testRedis = await startTestRedis();
    testDb = await startTestDatabase();
    app = await createApp(createLogger('inventory', { level: 'silent' }), {
      config: testConfig(),
      db: testDb.db,
      redis: testRedis.redis,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    await testDb.db
      .insertInto('stock_items')
      .values({
        store_id: 's1',
        product_id: 'p1',
        available: 5,
        unit_price_minor: 49_900,
        updated_at: new Date(),
      })
      .execute();
    const result = await app
      .get(ReservationService)
      .reserve({ storeId: 's1', productId: 'p1', userId: 'user-1', quantity: 2 });
    if (result.outcome !== 'RESERVED') throw new Error('seed reservation failed');
    reservationId = result.reservationId;
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await testRedis.stop();
    await testDb.stop();
  });

  function hold(id: string, body: unknown, token = TEST_INTERNAL_TOKEN) {
    return app.inject({
      method: 'POST',
      url: `/internal/reservations/${id}/hold`,
      headers: { 'x-internal-token': token },
      payload: body as Record<string, unknown>,
    });
  }

  it('holds the reservation for the order and returns what checkout needs', async () => {
    const orderId = randomUUID();
    const res = await hold(reservationId, { user_id: 'user-1', order_id: orderId });

    expect(res.statusCode).toBe(200);
    expect(holdReservationResponseSchema.parse(res.json())).toEqual({
      reservation_id: reservationId,
      store_id: 's1',
      product_id: 'p1',
      qty: 2,
      unit_price_minor: 49_900,
    });
    expect((await hold(reservationId, { user_id: 'user-1', order_id: orderId })).statusCode).toBe(
      200,
    );
    expect(
      (await hold(reservationId, { user_id: 'user-1', order_id: randomUUID() })).json(),
    ).toMatchObject({ status: 409, code: 'RESERVATION_UNAVAILABLE' });
  });

  it('refuses callers without the internal token', async () => {
    const res = await hold(reservationId, { user_id: 'u', order_id: randomUUID() }, 'wrong');
    expect(res.json()).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
  });

  it('rejects a malformed id or body', async () => {
    expect((await hold('not-a-uuid', { user_id: 'u', order_id: randomUUID() })).statusCode).toBe(
      400,
    );
    expect((await hold(reservationId, { user_id: 'u' })).json()).toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});
