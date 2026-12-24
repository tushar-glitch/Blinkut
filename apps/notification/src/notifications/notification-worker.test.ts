import { randomUUID } from 'node:crypto';
import { PoisonMessageError } from '@blinkut/service-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import { NotificationWorker } from './notification-worker.js';

function orderEvent(eventType: string, payload: Record<string, unknown>) {
  return {
    eventId: randomUUID(),
    eventType,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: 'checkout',
    correlationId: randomUUID(),
    aggregateId: payload.orderId,
    aggregateVersion: 1,
    payload: { userId: 'user-1', reservationId: randomUUID(), ...payload },
  };
}

const encode = (event: unknown) => Buffer.from(JSON.stringify(event));

describe('NotificationWorker', () => {
  let testDb: TestDatabase;
  let worker: NotificationWorker;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    worker = new NotificationWorker(testDb.db);
  }, 120_000);

  afterAll(() => testDb.stop());

  const sentFor = (orderId: string) =>
    testDb.db.selectFrom('notifications').selectAll().where('order_id', '=', orderId).execute();

  it('sends one notification per event, however often it is delivered', async () => {
    const orderId = randomUUID();
    const placed = orderEvent('order.placed', {
      orderId,
      storeId: 'store-1',
      productId: 'mango',
      quantity: 2,
      amountMinor: 19900,
      currency: 'INR',
    });
    const failed = orderEvent('order.failed', { orderId, reason: 'PAYMENT_TIMEOUT' });

    await worker.handle(encode(placed));
    await worker.handle(encode(placed));
    await worker.handle(encode(failed));

    const rows = await sentFor(orderId);
    expect(rows.map((row) => row.kind).sort()).toEqual(['order.failed', 'order.placed']);
    expect(rows.find((row) => row.kind === 'order.placed')?.message).toContain('₹199.00');
    expect(rows.find((row) => row.kind === 'order.failed')?.message).toContain('in time');
  });

  it('rejects anything that is not an order event as poison', async () => {
    await expect(worker.handle(Buffer.from('nope'))).rejects.toBeInstanceOf(PoisonMessageError);
    await expect(
      worker.handle(encode(orderEvent('order.shipped', { orderId: randomUUID() }))),
    ).rejects.toBeInstanceOf(PoisonMessageError);
  });
});
