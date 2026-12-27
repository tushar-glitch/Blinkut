import { randomUUID } from 'node:crypto';
import { inventoryEventSchema } from '@blinkut/contracts';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../testing/postgres.js';
import { ReservationSweeper } from './reservation-sweeper.js';
import { StockGate } from './stock-gate.js';
import { ReservationService } from './reservation.service.js';

describe('reservation lifecycle', () => {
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

  async function seedStock(available: number, productId = 'product-1') {
    const item = { storeId: `store-${randomUUID()}`, productId };
    await testDb.db
      .insertInto('stock_items')
      .values({
        store_id: item.storeId,
        product_id: productId,
        available,
        unit_price_minor: 49_900,
        updated_at: new Date(),
      })
      .execute();
    return item;
  }

  async function reserve(item: { storeId: string; productId: string }, quantity = 1) {
    const result = await service.reserve({ ...item, userId: 'user-1', quantity });
    if (result.outcome !== 'RESERVED') throw new Error(`expected RESERVED, got ${result.outcome}`);
    return result.reservationId;
  }

  async function expire(...reservationIds: string[]) {
    await testDb.db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', 'in', reservationIds)
      .execute();
  }

  function stockOf(item: { storeId: string; productId: string }) {
    return testDb.db
      .selectFrom('stock_items')
      .select(['available', 'reserved'])
      .where('store_id', '=', item.storeId)
      .where('product_id', '=', item.productId)
      .executeTakeFirstOrThrow();
  }

  function statusOf(reservationId: string) {
    return testDb.db
      .selectFrom('reservations')
      .select(['status', 'release_reason'])
      .where('id', '=', reservationId)
      .executeTakeFirstOrThrow();
  }

  async function lastEvent(item: { storeId: string; productId: string }) {
    const row = await testDb.db
      .selectFrom('outbox')
      .select('envelope')
      .where('message_key', '=', `${item.storeId}:${item.productId}`)
      .orderBy('position', 'desc')
      .executeTakeFirstOrThrow();
    return inventoryEventSchema.parse(row.envelope);
  }

  describe('hold', () => {
    it('holds an active reservation and returns what checkout needs to price it', async () => {
      const item = await seedStock(5);
      const reservationId = await reserve(item, 2);
      const orderId = randomUUID();

      const result = await service.hold({ reservationId, userId: 'user-1', orderId });

      expect(result).toEqual({ outcome: 'HELD', ...item, quantity: 2, unitPriceMinor: 49_900 });
      expect((await statusOf(reservationId)).status).toBe('HELD');
      expect(await service.hold({ reservationId, userId: 'user-1', orderId })).toEqual(result);

      const { expires_at, created_at } = await testDb.db
        .selectFrom('reservations')
        .select(['expires_at', 'created_at'])
        .where('id', '=', reservationId)
        .executeTakeFirstOrThrow();
      const leaseSeconds = (expires_at.getTime() - created_at.getTime()) / 1000;
      expect(leaseSeconds).toBeGreaterThan(890);
      expect(leaseSeconds).toBeLessThan(910);
    });

    it('refuses another user, another order and an expired reservation', async () => {
      const item = await seedStock(5);
      const reservationId = await reserve(item);
      const orderId = randomUUID();

      expect(await service.hold({ reservationId, userId: 'user-2', orderId })).toEqual({
        outcome: 'UNAVAILABLE',
      });

      await service.hold({ reservationId, userId: 'user-1', orderId });
      expect(
        await service.hold({ reservationId, userId: 'user-1', orderId: randomUUID() }),
      ).toEqual({ outcome: 'UNAVAILABLE' });

      const expiredId = await reserve(item);
      await expire(expiredId);
      expect(await service.hold({ reservationId: expiredId, userId: 'user-1', orderId })).toEqual({
        outcome: 'UNAVAILABLE',
      });
    });
  });

  describe('confirm', () => {
    it('consumes the reserved units once and emits the event', async () => {
      const item = await seedStock(5);
      const reservationId = await reserve(item, 2);
      const orderId = randomUUID();
      await service.hold({ reservationId, userId: 'user-1', orderId });

      expect(await service.confirm(reservationId, orderId)).toBe('APPLIED');
      expect(await service.confirm(reservationId, orderId)).toBe('SKIPPED');

      expect(await stockOf(item)).toEqual({ available: 3, reserved: 0 });
      expect((await statusOf(reservationId)).status).toBe('CONFIRMED');
      expect(await lastEvent(item)).toMatchObject({
        eventType: 'inventory.reservation-confirmed',
        aggregateVersion: 2,
        payload: { reservationId, orderId, quantity: 2, stock: { available: 3, reserved: 0 } },
      });
    });

    it('skips a reservation that was never held or was held for another order', async () => {
      const item = await seedStock(5);
      const reservationId = await reserve(item);
      expect(await service.confirm(reservationId, randomUUID())).toBe('SKIPPED');

      await service.hold({ reservationId, userId: 'user-1', orderId: randomUUID() });
      expect(await service.confirm(reservationId, randomUUID())).toBe('SKIPPED');
      expect(await stockOf(item)).toEqual({ available: 4, reserved: 1 });
    });

    it('settles a confirmation whose stock move was lost, exactly once', async () => {
      const item = await seedStock(5);
      const reservationId = await reserve(item, 2);
      const orderId = randomUUID();
      await service.hold({ reservationId, userId: 'user-1', orderId });
      // What a crash between the two steps leaves behind: confirmed, counters not yet moved.
      await testDb.db
        .updateTable('reservations')
        .set({
          status: 'CONFIRMED',
          stock_settled: false,
          updated_at: sql<Date>`now() - interval '1 minute'`,
        })
        .where('id', '=', reservationId)
        .execute();
      expect(await stockOf(item)).toEqual({ available: 3, reserved: 2 });

      const settled = await Promise.all([service.settleUnsettled(10), service.settleUnsettled(10)]);

      expect(settled.reduce((a, b) => a + b)).toBeGreaterThanOrEqual(1);
      expect(await stockOf(item)).toEqual({ available: 3, reserved: 0 });
      expect(await lastEvent(item)).toMatchObject({
        eventType: 'inventory.reservation-confirmed',
        payload: { reservationId, orderId, stock: { available: 3, reserved: 0 } },
      });
      expect(await service.settleUnsettled(10)).toBe(0);
    });
  });

  describe('release', () => {
    it('returns held units to stock once and emits the event', async () => {
      const item = await seedStock(5);
      const reservationId = await reserve(item, 2);
      const orderId = randomUUID();
      await service.hold({ reservationId, userId: 'user-1', orderId });

      expect(await service.release(reservationId, orderId, 'PAYMENT_FAILED')).toBe('APPLIED');
      expect(await service.release(reservationId, orderId, 'PAYMENT_FAILED')).toBe('SKIPPED');

      expect(await stockOf(item)).toEqual({ available: 5, reserved: 0 });
      expect(await statusOf(reservationId)).toEqual({
        status: 'RELEASED',
        release_reason: 'PAYMENT_FAILED',
      });
      expect(await lastEvent(item)).toMatchObject({
        eventType: 'inventory.reservation-released',
        payload: { reservationId, quantity: 2, reason: 'PAYMENT_FAILED' },
      });
    });

    it('never releases a confirmed reservation', async () => {
      const item = await seedStock(5);
      const reservationId = await reserve(item);
      const orderId = randomUUID();
      await service.hold({ reservationId, userId: 'user-1', orderId });
      await service.confirm(reservationId, orderId);

      expect(await service.release(reservationId, orderId, 'PAYMENT_TIMEOUT')).toBe('SKIPPED');
      expect(await stockOf(item)).toEqual({ available: 4, reserved: 0 });
    });
  });

  describe('expiry', () => {
    // The sweeper is global, so start each test with nothing left over from earlier ones.
    beforeEach(async () => {
      while ((await service.expireDue(1000)) > 0);
    });

    it('releases reservations and holds past their expiry, and nothing else', async () => {
      const item = await seedStock(10);
      const due = await reserve(item, 2);
      const fresh = await reserve(item, 3);
      const heldLapsed = await reserve(item, 1);
      const heldLive = await reserve(item, 1);
      await service.hold({ reservationId: heldLapsed, userId: 'user-1', orderId: randomUUID() });
      await service.hold({ reservationId: heldLive, userId: 'user-1', orderId: randomUUID() });
      await expire(due, heldLapsed);

      expect(await service.expireDue(100)).toBe(2);

      expect(await statusOf(due)).toEqual({ status: 'RELEASED', release_reason: 'EXPIRED' });
      expect(await statusOf(heldLapsed)).toEqual({
        status: 'RELEASED',
        release_reason: 'PAYMENT_TIMEOUT',
      });
      expect((await statusOf(fresh)).status).toBe('ACTIVE');
      expect((await statusOf(heldLive)).status).toBe('HELD');
      expect(await stockOf(item)).toEqual({ available: 6, reserved: 4 });
    });

    it('lets concurrent sweepers share the work without double-releasing', async () => {
      const items = await Promise.all([seedStock(100), seedStock(100, 'product-2')]);
      const ids = (
        await Promise.all(
          items.map((item) => Promise.all(Array.from({ length: 100 }, () => reserve(item)))),
        )
      ).flat();
      await expire(...ids);

      const sweepUntilDone = async () => {
        let total = 0;
        for (let n = await service.expireDue(20); n > 0; n = await service.expireDue(20))
          total += n;
        return total;
      };
      const totals = await Promise.all(Array.from({ length: 5 }, sweepUntilDone));

      expect(totals.reduce((a, b) => a + b, 0)).toBe(200);
      for (const item of items)
        expect(await stockOf(item)).toEqual({ available: 100, reserved: 0 });
      const { count } = await testDb.db
        .selectFrom('outbox')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .where('event_type', '=', 'inventory.reservation-released')
        .where(
          'message_key',
          'in',
          items.map((i) => `${i.storeId}:${i.productId}`),
        )
        .executeTakeFirstOrThrow();
      expect(Number(count)).toBe(200);
    }, 30_000);

    it('conserves stock while buyers reserve during a sweep', async () => {
      const item = await seedStock(50);
      const expired = await Promise.all(Array.from({ length: 30 }, () => reserve(item)));
      await expire(...expired);

      await Promise.all([
        service.expireDue(100),
        ...Array.from({ length: 100 }, () =>
          service.reserve({ ...item, userId: 'u', quantity: 1 }),
        ),
      ]);

      const stock = await stockOf(item);
      const { total } = await testDb.db
        .selectFrom('reservations')
        .select((eb) => eb.fn.sum<string>('quantity').as('total'))
        .where('store_id', '=', item.storeId)
        .where('status', '=', 'ACTIVE')
        .executeTakeFirstOrThrow();
      expect(stock.available + stock.reserved).toBe(50);
      expect(Number(total)).toBe(stock.reserved);
    }, 30_000);

    it('sweeps in batches until nothing is due', async () => {
      const item = await seedStock(250);
      const ids = await Promise.all(Array.from({ length: 250 }, () => reserve(item)));
      await expire(...ids);

      const sweeper = new ReservationSweeper(service, { RESERVATION_SWEEP_INTERVAL_MS: 0 });

      expect(await sweeper.sweep()).toBe(250);
      expect(await stockOf(item)).toEqual({ available: 250, reserved: 0 });
    }, 30_000);
  });
});
