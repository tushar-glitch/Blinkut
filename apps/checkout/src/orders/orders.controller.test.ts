import { randomUUID } from 'node:crypto';
import { orderEventSchema, orderResponseSchema } from '@blinkut/contracts';
import { createLogger, issueAccessToken } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { TEST_JWT_SECRET, testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import { holdOk, paymentOk, startStub, type StubServer } from '../testing/stubs.js';

describe('checkout HTTP API', () => {
  let testDb: TestDatabase;
  let inventory: StubServer;
  let provider: StubServer;
  let app: NestFastifyApplication;
  let token: string;

  beforeAll(async () => {
    [testDb, inventory, provider] = await Promise.all([
      startTestDatabase(),
      startStub(holdOk()),
      startStub(paymentOk),
    ]);
    app = await createHttpApp(
      AppModule.forRoot({
        config: testConfig({ INVENTORY_URL: inventory.url, PAYMENT_PROVIDER_URL: provider.url }),
        db: testDb.db,
      }),
      createLogger('checkout', { level: 'silent' }),
      { rawBody: true },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    token = await issueAccessToken(TEST_JWT_SECRET, 'user-1', 600);
  }, 180_000);

  beforeEach(() => {
    inventory.respond(holdOk());
    provider.respond(paymentOk);
    inventory.calls.length = 0;
    provider.calls.length = 0;
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([testDb.stop(), inventory.stop(), provider.stop()]);
  });

  function checkout(reservationId: string, key: string | null, bearer = token) {
    return app.inject({
      method: 'POST',
      url: '/api/checkout',
      headers: {
        authorization: `Bearer ${bearer}`,
        ...(key === null ? {} : { 'idempotency-key': key }),
      },
      payload: { reservation_id: reservationId },
    });
  }

  function outboxFor(orderId: string) {
    return testDb.db
      .selectFrom('outbox')
      .select('envelope')
      .where('message_key', '=', orderId)
      .execute();
  }

  it('places the order, writes order.placed and requests payment', async () => {
    const reservationId = randomUUID();

    const res = await checkout(reservationId, 'key-1');

    expect(res.statusCode).toBe(201);
    const order = orderResponseSchema.parse(res.json());
    expect(order).toMatchObject({
      status: 'PENDING_PAYMENT',
      failure_reason: null,
      reservation_id: reservationId,
      qty: 2,
      amount_minor: 99_800,
      currency: 'INR',
    });
    expect(inventory.calls[0]?.body).toEqual({ user_id: 'user-1', order_id: order.id });
    expect(provider.calls[0]?.body).toEqual({
      order_id: order.id,
      amount_minor: 99_800,
      currency: 'INR',
    });

    const events = await outboxFor(order.id);
    expect(events.map((e) => orderEventSchema.parse(e.envelope).eventType)).toEqual([
      'order.placed',
    ]);
  });

  it('answers a retry with the same order and does the work once', async () => {
    const reservationId = randomUUID();
    const first = orderResponseSchema.parse((await checkout(reservationId, 'key-2')).json());

    const again = await checkout(reservationId, 'key-2');

    expect(orderResponseSchema.parse(again.json()).id).toBe(first.id);
    expect(inventory.calls).toHaveLength(1);
    expect(provider.calls).toHaveLength(1);
    expect(await outboxFor(first.id)).toHaveLength(1);
  });

  it('creates one order when the same checkout arrives many times at once', async () => {
    const reservationId = randomUUID();

    const responses = await Promise.all(
      Array.from({ length: 8 }, () => checkout(reservationId, 'key-burst')),
    );

    const ids = new Set(responses.map((r) => orderResponseSchema.parse(r.json()).id));
    expect(ids.size).toBe(1);
    const [id] = ids;
    expect(await outboxFor(id ?? '')).toHaveLength(1);
  });

  it('rejects reusing a key for another reservation', async () => {
    await checkout(randomUUID(), 'key-3');
    const res = await checkout(randomUUID(), 'key-3');
    expect(res.json()).toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('requires an Idempotency-Key', async () => {
    const res = await checkout(randomUUID(), null);
    expect(res.json()).toMatchObject({ status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  });

  it('answers 409 and records nothing when inventory will not hold the reservation', async () => {
    inventory.respond(() => ({ status: 409, body: { code: 'RESERVATION_UNAVAILABLE' } }));

    const res = await checkout(randomUUID(), 'key-4');

    expect(res.json()).toMatchObject({ status: 409, code: 'RESERVATION_UNAVAILABLE' });
    expect(provider.calls).toHaveLength(0);
  });

  it('answers 503 with Retry-After when inventory is down', async () => {
    inventory.respond(() => ({ status: 503 }));

    const res = await checkout(randomUUID(), 'key-5');

    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('1');
    expect(res.json()).toMatchObject({ code: 'OVERLOADED' });
  });

  it('keeps the order when the provider is down, and requests payment on retry', async () => {
    const reservationId = randomUUID();
    provider.respond(() => ({ status: 502 }));
    const first = await checkout(reservationId, 'key-6');
    expect(first.statusCode).toBe(201);

    provider.respond(paymentOk);
    await checkout(reservationId, 'key-6');

    const order = orderResponseSchema.parse(first.json());
    const row = await testDb.db
      .selectFrom('orders')
      .select('payment_id')
      .where('id', '=', order.id)
      .executeTakeFirstOrThrow();
    expect(row.payment_id).toMatch(/^pay_/);
  });

  it('shows an order to its owner only', async () => {
    const order = orderResponseSchema.parse((await checkout(randomUUID(), 'key-7')).json());
    const other = await issueAccessToken(TEST_JWT_SECRET, 'user-2', 600);

    const mine = await app.inject({
      method: 'GET',
      url: `/api/orders/${order.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const theirs = await app.inject({
      method: 'GET',
      url: `/api/orders/${order.id}`,
      headers: { authorization: `Bearer ${other}` },
    });

    expect(orderResponseSchema.parse(mine.json())).toEqual(order);
    expect(theirs.statusCode).toBe(404);
  });

  it('requires a token', async () => {
    const res = await checkout(randomUUID(), 'key-8', 'garbage');
    expect(res.statusCode).toBe(401);
  });
});
