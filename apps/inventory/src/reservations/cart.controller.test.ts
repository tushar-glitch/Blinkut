import { randomUUID } from 'node:crypto';
import { problemSchema, reserveResponseSchema } from '@blinkut/contracts';
import { createLogger, issueAccessToken } from '@blinkut/platform';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { startTestRedis, type TestRedis } from '@blinkut/service-kit/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { TEST_JWT_SECRET as JWT_SECRET, testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';

describe('POST /api/cart/reserve', () => {
  let testDb: TestDatabase;
  let app: NestFastifyApplication;
  let token: string;

  let testRedis: TestRedis;

  beforeAll(async () => {
    testRedis = await startTestRedis();
    testDb = await startTestDatabase();
    const config = testConfig();
    const logger = createLogger('inventory', { level: 'silent' });
    app = await createApp(logger, { config, db: testDb.db, redis: testRedis.redis });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    token = await issueAccessToken(JWT_SECRET, 'user-1', 60);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await testRedis.stop();
    await testDb.stop();
  });

  async function seedStock(available: number): Promise<string> {
    const storeId = `store-${randomUUID()}`;
    await testDb.db
      .insertInto('stock_items')
      .values({
        store_id: storeId,
        product_id: 'product-1',
        available,
        unit_price_minor: 49_900,
        updated_at: new Date(),
      })
      .execute();
    return storeId;
  }

  function reserve(body: unknown, authorization = `Bearer ${token}`) {
    return app.inject({
      method: 'POST',
      url: '/api/cart/reserve',
      headers: { authorization, 'content-type': 'application/json' },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  function expectProblem(res: Awaited<ReturnType<typeof reserve>>, status: number, code: string) {
    expect(res.statusCode).toBe(status);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(problemSchema.parse(res.json())).toMatchObject({ status, code });
  }

  it('reserves stock for the authenticated user', async () => {
    const storeId = await seedStock(3);

    const res = await reserve({ store_id: storeId, product_id: 'product-1', qty: 2 });

    expect(res.statusCode).toBe(201);
    const body = reserveResponseSchema.parse(res.json());
    const reservation = await testDb.db
      .selectFrom('reservations')
      .select(['user_id', 'quantity'])
      .where('id', '=', body.reservation_id)
      .executeTakeFirstOrThrow();
    expect(reservation).toEqual({ user_id: 'user-1', quantity: 2 });
  });

  it('defaults to one unit', async () => {
    const storeId = await seedStock(1);
    const res = await reserve({ store_id: storeId, product_id: 'product-1' });
    expect(res.statusCode).toBe(201);
  });

  it('answers 409 SOLD_OUT when stock is gone', async () => {
    const storeId = await seedStock(1);
    await reserve({ store_id: storeId, product_id: 'product-1' });
    expectProblem(await reserve({ store_id: storeId, product_id: 'product-1' }), 409, 'SOLD_OUT');
  });

  it('answers 404 for a product the store does not sell', async () => {
    expectProblem(
      await reserve({ store_id: 'nowhere', product_id: 'product-1' }),
      404,
      'NOT_FOUND',
    );
  });

  it.each([
    ['a missing store', { product_id: 'product-1' }],
    ['a zero quantity', { store_id: 's', product_id: 'p', qty: 0 }],
    ['a quantity over the cap', { store_id: 's', product_id: 'p', qty: 11 }],
    ['a fractional quantity', { store_id: 's', product_id: 'p', qty: 1.5 }],
    ['malformed JSON', '{"store_id":'],
  ])('answers 400 for %s', async (_case, body) => {
    expectProblem(await reserve(body), 400, 'VALIDATION_FAILED');
  });

  it.each([
    ['no token', ''],
    ['a non-bearer scheme', `Basic ${Buffer.from('a:b').toString('base64')}`],
    ['a forged token', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'],
  ])('answers 401 for %s', async (_case, authorization) => {
    expectProblem(
      await reserve({ store_id: 's', product_id: 'p' }, authorization),
      401,
      'UNAUTHORIZED',
    );
  });
});
