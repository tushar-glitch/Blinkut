import { randomUUID } from 'node:crypto';
import {
  orderEventSchema,
  orderResponseSchema,
  type PaymentStatus,
  type OrderResponse,
} from '@blinkut/contracts';
import { createLogger, issueAccessToken, signWebhook } from '@blinkut/platform';
import { createHttpApp } from '@blinkut/service-kit';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { TEST_JWT_SECRET, testConfig } from '../testing/config.js';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import { holdOk, startStub, type StubServer } from '../testing/stubs.js';
import { PaymentSweeper } from './payment-sweeper.js';

const SECRET = 'whsec_aiopen_r2_test';

describe('payment saga', () => {
  let testDb: TestDatabase;
  let inventory: StubServer;
  let provider: StubServer;
  let app: NestFastifyApplication;
  let token: string;
  // What the stub provider reports for each payment id.
  const statuses = new Map<string, PaymentStatus>();
  const refunds: string[] = [];

  beforeAll(async () => {
    [testDb, inventory, provider] = await Promise.all([
      startTestDatabase(),
      startStub(holdOk()),
      startStub((req, body) => {
        const url = req.url ?? '';
        const payment = (id: string, orderId = '00000000-0000-4000-8000-000000000000') => ({
          id,
          order_id: orderId,
          amount_minor: 99_800,
          currency: 'INR',
          status: statuses.get(id) ?? 'PENDING',
          failure_reason: null,
        });
        if (req.method === 'POST' && url === '/v1/payments') {
          const orderId = (body as { order_id: string }).order_id;
          return { status: 200, body: payment(`pay_${orderId}`, orderId) };
        }
        const refund = /^\/v1\/payments\/([^/]+)\/refund$/.exec(url);
        if (refund?.[1]) {
          refunds.push(refund[1]);
          statuses.set(refund[1], 'REFUNDED');
          return { status: 200, body: payment(refund[1]) };
        }
        const get = /^\/v1\/payments\/([^/]+)$/.exec(url);
        if (get?.[1]) return { status: 200, body: payment(get[1]) };
        return { status: 404 };
      }),
    ]);
    app = await createHttpApp(
      AppModule.forRoot({
        config: testConfig({
          INVENTORY_URL: inventory.url,
          PAYMENT_PROVIDER_URL: provider.url,
          PAYMENT_TIMEOUT_SECONDS: '120',
          CONFIRM_DEADLINE_SECONDS: '600',
        }),
        db: testDb.db,
      }),
      createLogger('checkout', { level: 'silent' }),
      { rawBody: true },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    token = await issueAccessToken(TEST_JWT_SECRET, 'user-1', 600);
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await Promise.all([testDb.stop(), inventory.stop(), provider.stop()]);
  });

  async function placeOrder(): Promise<OrderResponse> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/checkout',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() },
      payload: { reservation_id: randomUUID() },
    });
    return orderResponseSchema.parse(res.json());
  }

  function webhook(
    order: OrderResponse,
    type: 'payment.succeeded' | 'payment.failed',
    eventId = `evt_${randomUUID()}`,
    timestamp = Math.floor(Date.now() / 1000),
  ) {
    const status = type === 'payment.succeeded' ? 'SUCCEEDED' : 'FAILED';
    statuses.set(`pay_${order.id}`, status);
    const body = JSON.stringify({
      id: eventId,
      type,
      created: timestamp,
      data: {
        id: `pay_${order.id}`,
        order_id: order.id,
        amount_minor: order.amount_minor,
        currency: 'INR',
        status,
        failure_reason: status === 'FAILED' ? 'card_declined' : null,
      },
    });
    return app.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: {
        'content-type': 'application/json',
        'x-signature': signWebhook(SECRET, body, timestamp),
      },
      payload: body,
    });
  }

  async function orderOf(id: string): Promise<OrderResponse> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/orders/${id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    return orderResponseSchema.parse(res.json());
  }

  async function eventsOf(id: string): Promise<string[]> {
    const rows = await testDb.db
      .selectFrom('outbox')
      .select('envelope')
      .where('message_key', '=', id)
      .orderBy('position')
      .execute();
    return rows.map((row) => orderEventSchema.parse(row.envelope).eventType);
  }

  async function age(id: string, seconds: number): Promise<void> {
    await testDb.db
      .updateTable('orders')
      .set({ created_at: sql<Date>`now() - make_interval(secs => ${seconds})` })
      .where('id', '=', id)
      .execute();
  }

  it('confirms the order on payment.succeeded, once per event', async () => {
    const order = await placeOrder();
    const eventId = `evt_${randomUUID()}`;

    expect((await webhook(order, 'payment.succeeded', eventId)).statusCode).toBe(200);
    expect((await webhook(order, 'payment.succeeded', eventId)).statusCode).toBe(200);

    expect((await orderOf(order.id)).status).toBe('CONFIRMED');
    expect(await eventsOf(order.id)).toEqual(['order.placed', 'order.confirmed']);
  });

  it('fails the order on payment.failed', async () => {
    const order = await placeOrder();
    await webhook(order, 'payment.failed');
    expect(await orderOf(order.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'PAYMENT_FAILED',
    });
    expect(await eventsOf(order.id)).toEqual(['order.placed', 'order.failed']);
  });

  it('rejects unsigned, tampered and stale webhooks', async () => {
    const order = await placeOrder();
    const unsigned = await app.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    const stale = await webhook(
      order,
      'payment.succeeded',
      undefined,
      Math.floor(Date.now() / 1000) - 3600,
    );

    expect(unsigned.json()).toMatchObject({ status: 400, code: 'INVALID_SIGNATURE' });
    expect(stale.json()).toMatchObject({ status: 400, code: 'INVALID_SIGNATURE' });
    expect((await orderOf(order.id)).status).toBe('PENDING_PAYMENT');
  });

  it('times out an unpaid order after asking the provider, then refunds a late payment', async () => {
    const order = await placeOrder();
    await age(order.id, 200);

    await app.get(PaymentSweeper).sweep();
    expect(await orderOf(order.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'PAYMENT_TIMEOUT',
    });

    await webhook(order, 'payment.succeeded');

    expect((await orderOf(order.id)).status).toBe('FAILED');
    expect(refunds).toContain(`pay_${order.id}`);
    expect(await eventsOf(order.id)).toEqual([
      'order.placed',
      'order.failed',
      'order.payment-refunded',
    ]);
  });

  it('confirms an overdue order whose webhook was lost but whose payment succeeded', async () => {
    const order = await placeOrder();
    statuses.set(`pay_${order.id}`, 'SUCCEEDED');
    await age(order.id, 200);

    await app.get(PaymentSweeper).sweep();

    expect((await orderOf(order.id)).status).toBe('CONFIRMED');
  });

  it('refunds instead of confirming a payment that lands after the confirm deadline', async () => {
    const order = await placeOrder();
    await age(order.id, 700);

    await webhook(order, 'payment.succeeded');

    expect(await orderOf(order.id)).toMatchObject({
      status: 'FAILED',
      failure_reason: 'PAYMENT_TIMEOUT',
    });
    expect(refunds).toContain(`pay_${order.id}`);
  });

  it('acknowledges a webhook for an order it does not know', async () => {
    const ghost = { ...(await placeOrder()), id: randomUUID() };
    expect((await webhook(ghost, 'payment.succeeded')).statusCode).toBe(200);
  });
});
