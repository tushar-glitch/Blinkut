import { randomUUIDv7 } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { INVENTORY_CONFIG, type InventoryConfig } from '../config.js';
import { DATABASE, type InventoryDb } from '../database/database.js';
import type { InventoryDatabase, ReleaseReason } from '../database/schema.js';
import { inventoryEvent } from '../events/inventory-event.js';
import { appendToOutbox } from '../events/outbox.js';

export interface ReserveCommand {
  storeId: string;
  productId: string;
  userId: string;
  quantity: number;
}

export type ReserveResult =
  | { outcome: 'RESERVED'; reservationId: string; expiresAt: Date }
  | { outcome: 'SOLD_OUT' }
  | { outcome: 'NOT_FOUND' };

export interface HoldCommand {
  reservationId: string;
  userId: string;
  orderId: string;
}

export type HoldResult =
  | {
      outcome: 'HELD';
      storeId: string;
      productId: string;
      quantity: number;
      unitPriceMinor: number;
    }
  | { outcome: 'UNAVAILABLE' };

// APPLIED changed state; SKIPPED means the reservation was not in the expected state, which is
// also what a redelivered message sees, so callers can acknowledge either way.
export type TransitionResult = 'APPLIED' | 'SKIPPED';

interface ReservationRef {
  id: string;
  store_id: string;
  product_id: string;
  quantity: number;
}

@Injectable()
export class ReservationService {
  constructor(
    @Inject(DATABASE) private readonly db: InventoryDb,
    @Inject(INVENTORY_CONFIG)
    private readonly config: Pick<InventoryConfig, 'RESERVATION_TTL_SECONDS'>,
  ) {}

  reserve(command: ReserveCommand): Promise<ReserveResult> {
    const { storeId, productId, userId, quantity } = command;

    return this.db.transaction().execute(async (trx): Promise<ReserveResult> => {
      // The conditional decrement is the oversell guard: concurrent writers queue on the row
      // lock and Postgres re-checks `available >= quantity` against the committed row.
      const stock = await trx
        .updateTable('stock_items')
        .set((eb) => ({
          available: eb('available', '-', quantity),
          reserved: eb('reserved', '+', quantity),
          version: eb('version', '+', 1),
          updated_at: sql<Date>`now()`,
        }))
        .where('store_id', '=', storeId)
        .where('product_id', '=', productId)
        .where('available', '>=', quantity)
        .returning(['available', 'reserved', 'version'])
        .executeTakeFirst();

      if (!stock) {
        const exists = await trx
          .selectFrom('stock_items')
          .select('version')
          .where('store_id', '=', storeId)
          .where('product_id', '=', productId)
          .executeTakeFirst();
        return { outcome: exists ? 'SOLD_OUT' : 'NOT_FOUND' };
      }

      const reservation = await trx
        .insertInto('reservations')
        .values({
          id: randomUUIDv7(),
          store_id: storeId,
          product_id: productId,
          user_id: userId,
          quantity,
          status: 'ACTIVE',
          order_id: null,
          release_reason: null,
          expires_at: sql<Date>`now() + make_interval(secs => ${this.config.RESERVATION_TTL_SECONDS})`,
        })
        .returning(['id', 'expires_at'])
        .executeTakeFirstOrThrow();

      await appendToOutbox(
        trx,
        inventoryEvent('inventory.reservation-created', stock.version, {
          storeId,
          productId,
          stock: { available: stock.available, reserved: stock.reserved },
          reservationId: reservation.id,
          userId,
          quantity,
          expiresAt: reservation.expires_at.toISOString(),
        }),
      );

      return {
        outcome: 'RESERVED',
        reservationId: reservation.id,
        expiresAt: reservation.expires_at,
      };
    });
  }

  // Moves the reservation out of the sweeper's reach while payment runs. Re-holding for the same
  // order succeeds again, so a retried checkout gets the same answer.
  async hold({ reservationId, userId, orderId }: HoldCommand): Promise<HoldResult> {
    const reservation = await this.db
      .updateTable('reservations')
      .set({ status: 'HELD', order_id: orderId, updated_at: sql<Date>`now()` })
      .where('id', '=', reservationId)
      .where('user_id', '=', userId)
      .where((eb) =>
        eb.or([
          eb.and([eb('status', '=', 'ACTIVE'), eb('expires_at', '>', sql<Date>`now()`)]),
          eb.and([eb('status', '=', 'HELD'), eb('order_id', '=', orderId)]),
        ]),
      )
      .returning(['store_id', 'product_id', 'quantity'])
      .executeTakeFirst();
    if (!reservation) return { outcome: 'UNAVAILABLE' };

    const { unit_price_minor } = await this.db
      .selectFrom('stock_items')
      .select('unit_price_minor')
      .where('store_id', '=', reservation.store_id)
      .where('product_id', '=', reservation.product_id)
      .executeTakeFirstOrThrow();

    return {
      outcome: 'HELD',
      storeId: reservation.store_id,
      productId: reservation.product_id,
      quantity: reservation.quantity,
      unitPriceMinor: unit_price_minor,
    };
  }

  confirm(reservationId: string, orderId: string): Promise<TransitionResult> {
    return this.db.transaction().execute(async (trx) => {
      const reservation = await trx
        .updateTable('reservations')
        .set({ status: 'CONFIRMED', updated_at: sql<Date>`now()` })
        .where('id', '=', reservationId)
        .where('status', '=', 'HELD')
        .where('order_id', '=', orderId)
        .returning(['id', 'store_id', 'product_id', 'quantity'])
        .executeTakeFirst();
      if (!reservation) return 'SKIPPED';

      const stock = await this.adjustStock(trx, reservation, 0);
      await appendToOutbox(
        trx,
        inventoryEvent('inventory.reservation-confirmed', stock.version, {
          storeId: reservation.store_id,
          productId: reservation.product_id,
          stock: { available: stock.available, reserved: stock.reserved },
          reservationId,
          orderId,
          quantity: reservation.quantity,
        }),
      );
      return 'APPLIED';
    });
  }

  release(
    reservationId: string,
    orderId: string,
    reason: Extract<ReleaseReason, 'PAYMENT_FAILED' | 'PAYMENT_TIMEOUT'>,
  ): Promise<TransitionResult> {
    return this.db.transaction().execute(async (trx) => {
      const reservation = await trx
        .updateTable('reservations')
        .set({ status: 'RELEASED', release_reason: reason, updated_at: sql<Date>`now()` })
        .where('id', '=', reservationId)
        .where('status', '=', 'HELD')
        .where('order_id', '=', orderId)
        .returning(['id', 'store_id', 'product_id', 'quantity'])
        .executeTakeFirst();
      if (!reservation) return 'SKIPPED';

      await this.returnToStock(trx, reservation, reason);
      return 'APPLIED';
    });
  }

  // SKIP LOCKED lets several instances sweep at once without blocking on each other's rows or on
  // a reservation that checkout is holding right now.
  expireDue(limit: number): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const expired = await trx
        .updateTable('reservations')
        .set({ status: 'RELEASED', release_reason: 'EXPIRED', updated_at: sql<Date>`now()` })
        .where('status', '=', 'ACTIVE')
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('reservations')
            .select('id')
            .where('status', '=', 'ACTIVE')
            .where('expires_at', '<=', sql<Date>`now()`)
            .orderBy('expires_at')
            .limit(limit)
            .forUpdate()
            .skipLocked(),
        )
        .returning(['id', 'store_id', 'product_id', 'quantity'])
        .execute();

      // A fixed order for taking stock-row locks keeps two concurrent sweepers from deadlocking.
      expired.sort(
        (a, b) => a.store_id.localeCompare(b.store_id) || a.product_id.localeCompare(b.product_id),
      );
      // ponytail: one stock update per reservation; aggregate per product if hot-row lock time shows up.
      for (const reservation of expired) await this.returnToStock(trx, reservation, 'EXPIRED');
      return expired.length;
    });
  }

  private async returnToStock(
    trx: Transaction<InventoryDatabase>,
    reservation: ReservationRef,
    reason: ReleaseReason,
  ): Promise<void> {
    const stock = await this.adjustStock(trx, reservation, reservation.quantity);
    await appendToOutbox(
      trx,
      inventoryEvent('inventory.reservation-released', stock.version, {
        storeId: reservation.store_id,
        productId: reservation.product_id,
        stock: { available: stock.available, reserved: stock.reserved },
        reservationId: reservation.id,
        quantity: reservation.quantity,
        reason,
      }),
    );
  }

  // Takes the units out of reserved; those returned to stock go back to available.
  private adjustStock(
    trx: Transaction<InventoryDatabase>,
    reservation: ReservationRef,
    returnedToAvailable: number,
  ) {
    return trx
      .updateTable('stock_items')
      .set((eb) => ({
        available: eb('available', '+', returnedToAvailable),
        reserved: eb('reserved', '-', reservation.quantity),
        version: eb('version', '+', 1),
        updated_at: sql<Date>`now()`,
      }))
      .where('store_id', '=', reservation.store_id)
      .where('product_id', '=', reservation.product_id)
      .returning(['available', 'reserved', 'version'])
      .executeTakeFirstOrThrow();
  }
}
