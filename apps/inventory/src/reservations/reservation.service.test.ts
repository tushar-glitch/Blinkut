import { randomUUID } from 'node:crypto';
import { inventoryEventSchema } from '@blinkut/contracts';
import { runWithCorrelation } from '@blinkut/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import { StockGate } from './stock-gate.js';
import { ReservationService, type ReserveResult } from './reservation.service.js';

describe('ReservationService.reserve', () => {
  let testDb: TestDatabase;
  let service: ReservationService;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    service = new ReservationService(
      testDb.db,
      { RESERVATION_TTL_SECONDS: 300, RESERVATION_HOLD_SECONDS: 900 },
      new StockGate(),
    );
  }, 180_000);

  afterAll(async () => {
    await testDb.stop();
  });

  async function seedStock(available: number): Promise<{ storeId: string; productId: string }> {
    const item = { storeId: `store-${randomUUID()}`, productId: 'product-1' };
    await testDb.db
      .insertInto('stock_items')
      .values({
        store_id: item.storeId,
        product_id: item.productId,
        available,
        unit_price_minor: 49_900,
        updated_at: new Date(),
      })
      .execute();
    return item;
  }

  async function stockOf(storeId: string) {
    return testDb.db
      .selectFrom('stock_items')
      .select(['available', 'reserved', 'version'])
      .where('store_id', '=', storeId)
      .executeTakeFirstOrThrow();
  }

  async function outboxOf(storeId: string) {
    return testDb.db
      .selectFrom('outbox')
      .selectAll()
      .where('message_key', '=', `${storeId}:product-1`)
      .orderBy('position')
      .execute();
  }

  it('reserves stock, records the reservation and writes the event in one transaction', async () => {
    const item = await seedStock(5);

    const result = await runWithCorrelation({ correlationId: 'corr-reserve' }, () =>
      service.reserve({ ...item, userId: 'user-1', quantity: 2 }),
    );

    expect(result.outcome).toBe('RESERVED');
    expect(await stockOf(item.storeId)).toEqual({ available: 3, reserved: 2, version: 1 });

    const reservation = await testDb.db
      .selectFrom('reservations')
      .selectAll()
      .where('store_id', '=', item.storeId)
      .executeTakeFirstOrThrow();
    expect(reservation).toMatchObject({ status: 'ACTIVE', quantity: 2, user_id: 'user-1' });
    const ttlMs = reservation.expires_at.getTime() - reservation.created_at.getTime();
    expect(ttlMs).toBeGreaterThanOrEqual(299_000);
    expect(ttlMs).toBeLessThanOrEqual(301_000);

    const [row] = await outboxOf(item.storeId);
    const event = inventoryEventSchema.parse(row?.envelope);
    expect(event).toMatchObject({
      eventType: 'inventory.reservation-created',
      correlationId: 'corr-reserve',
      aggregateVersion: 1,
      payload: {
        reservationId: reservation.id,
        quantity: 2,
        stock: { available: 3, reserved: 2 },
        expiresAt: reservation.expires_at.toISOString(),
      },
    });
  });

  it('reports SOLD_OUT and changes nothing when stock is insufficient', async () => {
    const item = await seedStock(5);

    const result = await service.reserve({ ...item, userId: 'user-1', quantity: 6 });

    expect(result).toEqual({ outcome: 'SOLD_OUT' });
    expect(await stockOf(item.storeId)).toEqual({ available: 5, reserved: 0, version: 0 });
    expect(await outboxOf(item.storeId)).toHaveLength(0);
  });

  it('answers a sold-out product from the gate until this instance releases stock', async () => {
    const item = await seedStock(1);
    await service.reserve({ ...item, userId: 'user-1', quantity: 1 });
    expect((await service.reserve({ ...item, userId: 'user-2', quantity: 1 })).outcome).toBe(
      'SOLD_OUT',
    );

    // Restocked behind the service's back: the gate still answers for up to a second.
    await testDb.db
      .updateTable('stock_items')
      .set({ available: 5 })
      .where('store_id', '=', item.storeId)
      .execute();
    expect((await service.reserve({ ...item, userId: 'user-2', quantity: 1 })).outcome).toBe(
      'SOLD_OUT',
    );

    await testDb.db
      .updateTable('reservations')
      .set({ expires_at: new Date(0) })
      .where('store_id', '=', item.storeId)
      .execute();
    while ((await service.expireDue(1000)) > 0);
    expect((await service.reserve({ ...item, userId: 'user-2', quantity: 1 })).outcome).toBe(
      'RESERVED',
    );
  });

  it('reports NOT_FOUND for an unknown store and product', async () => {
    const result = await service.reserve({
      storeId: 'nowhere',
      productId: 'nothing',
      userId: 'user-1',
      quantity: 1,
    });
    expect(result).toEqual({ outcome: 'NOT_FOUND' });
  });

  it('never oversells when many buyers hit one product at once', async () => {
    const stock = 50;
    const buyers = 500;
    const item = await seedStock(stock);

    const results = await Promise.all(
      Array.from({ length: buyers }, (_, i) =>
        service.reserve({ ...item, userId: `user-${String(i)}`, quantity: 1 }),
      ),
    );

    const count = (outcome: ReserveResult['outcome']) =>
      results.filter((r) => r.outcome === outcome).length;
    expect(count('RESERVED')).toBe(stock);
    expect(count('SOLD_OUT')).toBe(buyers - stock);
    expect(await stockOf(item.storeId)).toEqual({ available: 0, reserved: stock, version: stock });

    const events = await outboxOf(item.storeId);
    expect(events.map((e) => e.aggregate_version)).toEqual(
      Array.from({ length: stock }, (_, i) => i + 1),
    );
  }, 30_000);

  it('keeps stock conserved under concurrent multi-unit reservations', async () => {
    const stock = 100;
    const item = await seedStock(stock);

    await Promise.all(
      Array.from({ length: 300 }, (_, i) =>
        service.reserve({ ...item, userId: `user-${String(i)}`, quantity: (i % 3) + 1 }),
      ),
    );

    const after = await stockOf(item.storeId);
    const { total } = await testDb.db
      .selectFrom('reservations')
      .select((eb) => eb.fn.sum<string>('quantity').as('total'))
      .where('store_id', '=', item.storeId)
      .executeTakeFirstOrThrow();
    expect(after.available + after.reserved).toBe(stock);
    expect(Number(total)).toBe(after.reserved);
    expect(after.available).toBeLessThan(3);
  }, 30_000);
});
