import { randomUUIDv7 } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { INVENTORY_CONFIG, type InventoryConfig } from '../config.js';
import { DATABASE, type InventoryDb } from '../database/database.js';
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
}
