import { randomUUID } from 'node:crypto';
import type { OrderEvent } from '@blinkut/contracts';
import { PoisonMessageError } from '@blinkut/service-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import { OrderSagaHandler } from './order-saga.handler.js';
import { ReservationService } from './reservation.service.js';
import { StockGate } from './stock-gate.js';

describe('OrderSagaHandler', () => {
  let testDb: TestDatabase;
  let service: ReservationService;
  let saga: OrderSagaHandler;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    service = new ReservationService(
      testDb.db,
      { RESERVATION_TTL_SECONDS: 300, RESERVATION_HOLD_SECONDS: 900 },
      new StockGate(),
    );
    saga = new OrderSagaHandler(service);
  }, 180_000);

  afterAll(async () => {
    await testDb.stop();
  });

  async function heldReservation() {
    const storeId = `store-${randomUUID()}`;
    await testDb.db
      .insertInto('stock_items')
      .values({
        store_id: storeId,
        product_id: 'p1',
        available: 3,
        unit_price_minor: 100,
        updated_at: new Date(),
      })
      .execute();
    const reserved = await service.reserve({
      storeId,
      productId: 'p1',
      userId: 'user-1',
      quantity: 1,
    });
    if (reserved.outcome !== 'RESERVED') throw new Error('seed failed');
    const orderId = randomUUID();
    await service.hold({ reservationId: reserved.reservationId, userId: 'user-1', orderId });
    return { storeId, reservationId: reserved.reservationId, orderId };
  }

  function orderEvent(
    eventType: 'order.confirmed' | 'order.failed',
    ref: { reservationId: string; orderId: string },
  ): Buffer {
    const base = {
      eventId: randomUUID(),
      schemaVersion: 1,
      occurredAt: new Date().toISOString(),
      producer: 'checkout',
      correlationId: randomUUID(),
      aggregateId: ref.orderId,
      aggregateVersion: 2,
    };
    const payload = { orderId: ref.orderId, userId: 'user-1', reservationId: ref.reservationId };
    const event: OrderEvent =
      eventType === 'order.confirmed'
        ? { ...base, eventType, payload: { ...payload, paymentId: 'pay_1' } }
        : { ...base, eventType, payload: { ...payload, reason: 'PAYMENT_FAILED' } };
    return Buffer.from(JSON.stringify(event));
  }

  function stockOf(storeId: string) {
    return testDb.db
      .selectFrom('stock_items')
      .select(['available', 'reserved'])
      .where('store_id', '=', storeId)
      .executeTakeFirstOrThrow();
  }

  it('consumes the held units when the order is confirmed, once', async () => {
    const ref = await heldReservation();
    const message = orderEvent('order.confirmed', ref);

    await saga.handle(message);
    await saga.handle(message);

    expect(await service.statusOf(ref.reservationId)).toBe('CONFIRMED');
    expect(await stockOf(ref.storeId)).toEqual({ available: 2, reserved: 0 });
  });

  it('returns the held units when the order fails, once', async () => {
    const ref = await heldReservation();
    const message = orderEvent('order.failed', ref);

    await saga.handle(message);
    await saga.handle(message);

    expect(await service.statusOf(ref.reservationId)).toBe('RELEASED');
    expect(await stockOf(ref.storeId)).toEqual({ available: 3, reserved: 0 });
  });

  it('marks messages that are not order events as poison', async () => {
    await expect(saga.handle(Buffer.from('nope'))).rejects.toBeInstanceOf(PoisonMessageError);
  });
});
