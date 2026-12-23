import { randomUUID } from 'node:crypto';
import { createLogger, issueAccessToken } from '@blinkut/platform';
import { startTestRedis, type TestRedis } from '@blinkut/service-kit/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { TEST_JWT_SECRET, testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';

describe('spike protection on POST /api/cart/reserve', () => {
  let testDb: TestDatabase;
  let testRedis: TestRedis;
  let app: NestFastifyApplication | undefined;

  beforeAll(async () => {
    [testDb, testRedis] = await Promise.all([startTestDatabase(), startTestRedis()]);
    await testDb.db
      .insertInto('stock_items')
      .values({
        store_id: 's1',
        product_id: 'p1',
        available: 10_000,
        unit_price_minor: 100,
        updated_at: new Date(),
      })
      .execute();
  });

  afterEach(async () => {
    await app?.close();
  });

  afterAll(async () => {
    await Promise.all([testDb.stop(), testRedis.stop()]);
  });

  async function start(overrides: Record<string, string>): Promise<NestFastifyApplication> {
    app = await createApp(createLogger('inventory', { level: 'silent' }), {
      config: testConfig(overrides),
      db: testDb.db,
      redis: testRedis.redis,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  }

  async function reserve(target: NestFastifyApplication, userId: string) {
    const token = await issueAccessToken(TEST_JWT_SECRET, userId, 60);
    return target.inject({
      method: 'POST',
      url: '/api/cart/reserve',
      headers: { authorization: `Bearer ${token}` },
      payload: { store_id: 's1', product_id: 'p1' },
    });
  }

  it('limits each user and says when to come back', async () => {
    const target = await start({ RESERVE_RATE_LIMIT_PER_SECOND: '2' });
    const user = `user-${randomUUID()}`;

    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push(await reserve(target, user));

    expect(statuses.map((r) => r.statusCode)).toEqual([201, 201, 429]);
    expect(statuses[2]?.headers['retry-after']).toBe('1');
    expect(statuses[2]?.json()).toMatchObject({ code: 'OVERLOADED' });
    expect((await reserve(target, `user-${randomUUID()}`)).statusCode).toBe(201);
  });

  it('sheds a burst beyond the waiting room with 429 instead of queueing it all', async () => {
    const target = await start({
      RESERVE_MAX_ACTIVE: '1',
      RESERVE_MAX_WAITING: '2',
      RESERVE_MAX_WAIT_MS: '5000',
    });

    const responses = await Promise.all(
      Array.from({ length: 30 }, () => reserve(target, `user-${randomUUID()}`)),
    );

    const shed = responses.filter((r) => r.statusCode === 429);
    expect(shed.length).toBeGreaterThan(0);
    expect(responses.filter((r) => r.statusCode === 201).length).toBeGreaterThanOrEqual(3);
    expect(shed.every((r) => r.headers['retry-after'] === '1')).toBe(true);
  });
});
