import { randomUUIDv7 } from 'node:crypto';
import {
  INVENTORY_EVENTS_TOPIC,
  inventoryAggregateId,
  type InventoryEvent,
} from '@blinkut/contracts';
import { counter } from '@blinkut/service-kit';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { INVENTORY_CONFIG, type InventoryConfig } from '../config.js';
import { DATABASE, type InventoryDb } from '../database/database.js';
import type { InventoryDatabase, ReleaseReason, ReservationStatus } from '../database/schema.js';
import { inventoryEvent } from '../events/inventory-event.js';
import { StockGate } from './stock-gate.js';

const reservations = counter(
  'reservations_total',
  'Reserve requests, by outcome and what answered',
  ['outcome', 'answered_by'],
);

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

interface ReserveRow {
  expires_at: Date | null;
  current_available: number | null;
}

interface ReservationRef {
  id: string;
  store_id: string;
  product_id: string;
  quantity: number;
}

// A CTE that turns off the WAL flush wait for the single statement it is part of, which is its own
// transaction. Referencing it (EXISTS) makes sure it runs before the hot row is touched.
const ASYNC_COMMIT = sql`commit_mode AS (SELECT set_config('synchronous_commit', 'off', true))`;

@Injectable()
export class ReservationService {
  private readonly logger = new Logger(ReservationService.name);

  constructor(
    @Inject(DATABASE) private readonly db: InventoryDb,
    @Inject(INVENTORY_CONFIG)
    private readonly config: Pick<
      InventoryConfig,
      'RESERVATION_TTL_SECONDS' | 'RESERVATION_HOLD_SECONDS'
    >,
    private readonly gate: StockGate,
  ) {}

  async reserve(command: ReserveCommand): Promise<ReserveResult> {
    const { storeId, productId, userId, quantity } = command;
    const key = inventoryAggregateId(storeId, productId);
    if (!this.gate.admits(key, quantity)) {
      reservations.labels('SOLD_OUT', 'gate').inc();
      return { outcome: 'SOLD_OUT' };
    }

    const reservationId = randomUUIDv7();
    // Version, stock and expiry come from the database; the statement overwrites these placeholders.
    const event = inventoryEvent('inventory.reservation-created', 1, {
      storeId,
      productId,
      stock: { available: 0, reserved: 0 },
      reservationId,
      userId,
      quantity,
      expiresAt: new Date(0).toISOString(),
    });

    // One statement, so the row lock is held for a single round trip. The conditional decrement
    // is the oversell guard: concurrent writers queue on the row lock and Postgres re-checks
    // `available >= quantity` against the committed row. The inserts only run if it matched.
    //
    // It also runs as its own transaction, committed inside the server, so no client round trip
    // happens while the lock is held. The commit does not wait for the WAL flush either: a
    // database crash can lose the last fraction of a second of reservations together with their
    // events and stock decrements, and those units simply become available again, which can never
    // oversell. Confirmations, releases and orders stay fully durable.
    const { rows } = await sql<ReserveRow>`
      WITH ${ASYNC_COMMIT}, stock AS (
        UPDATE inventory.stock_items
        SET available = available - ${quantity}, reserved = reserved + ${quantity},
            version = version + 1, updated_at = now()
        WHERE store_id = ${storeId} AND product_id = ${productId} AND available >= ${quantity}
          AND EXISTS (SELECT FROM commit_mode)
        RETURNING available, reserved, version
      ), reservation AS (
        INSERT INTO inventory.reservations (id, store_id, product_id, user_id, quantity, status, expires_at)
        SELECT ${reservationId}, ${storeId}, ${productId}, ${userId}, ${quantity}, 'ACTIVE',
               now() + make_interval(secs => ${this.config.RESERVATION_TTL_SECONDS})
        FROM stock
        RETURNING expires_at
      ), outbox AS (
        INSERT INTO inventory.outbox (event_id, topic, message_key, aggregate_version, event_type, envelope)
        SELECT ${event.eventId}, ${INVENTORY_EVENTS_TOPIC}, ${key}, stock.version, ${event.eventType},
               ${JSON.stringify(event)}::jsonb
                 || jsonb_build_object('aggregateVersion', stock.version)
                 || jsonb_build_object('payload', ${JSON.stringify(event.payload)}::jsonb || jsonb_build_object(
                      'stock', jsonb_build_object('available', stock.available, 'reserved', stock.reserved),
                      'expiresAt', to_char(reservation.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
        FROM stock, reservation
      )
      SELECT reservation.expires_at,
             (SELECT available FROM inventory.stock_items
              WHERE store_id = ${storeId} AND product_id = ${productId}) AS current_available
      FROM (SELECT) AS one LEFT JOIN reservation ON true
    `.execute(this.db);

    const row = rows[0];
    if (row?.expires_at) {
      reservations.labels('RESERVED', 'database').inc();
      return { outcome: 'RESERVED', reservationId, expiresAt: row.expires_at };
    }
    if (row?.current_available == null) {
      reservations.labels('NOT_FOUND', 'database').inc();
      return { outcome: 'NOT_FOUND' };
    }
    this.gate.remember(key, row.current_available);
    reservations.labels('SOLD_OUT', 'database').inc();
    return { outcome: 'SOLD_OUT' };
  }

  // Hands the reservation to an order for the length of payment, as a lease: the sweeper releases a
  // hold that outlives it, so a checkout that crashed mid-saga cannot strand stock. Checkout's own
  // payment timeout is far shorter. Re-holding for the same order succeeds again.
  async hold({ reservationId, userId, orderId }: HoldCommand): Promise<HoldResult> {
    const reservation = await this.db
      .updateTable('reservations')
      .set({
        status: 'HELD',
        order_id: orderId,
        expires_at: sql<Date>`now() + make_interval(secs => ${this.config.RESERVATION_HOLD_SECONDS})`,
        updated_at: sql<Date>`now()`,
      })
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

  async statusOf(reservationId: string): Promise<ReservationStatus | undefined> {
    const row = await this.db
      .selectFrom('reservations')
      .select('status')
      .where('id', '=', reservationId)
      .executeTakeFirst();
    return row?.status;
  }

  // Two steps, so the hot stock row is never locked across a disk flush, which under a flash sale
  // stalls every buyer queued on that row. The confirmation itself is one durable statement on the
  // reservation alone, and from then on the unit is sold: a confirmation never changes
  // `available`, so no later step can oversell. Moving it from reserved to sold, with its event,
  // follows in a fast asynchronous commit; if that is lost, the sweeper settles it again.
  async confirm(reservationId: string, orderId: string): Promise<TransitionResult> {
    const reservation = await this.db
      .updateTable('reservations')
      .set({ status: 'CONFIRMED', stock_settled: false, updated_at: sql<Date>`now()` })
      .where('id', '=', reservationId)
      .where('status', '=', 'HELD')
      .where('order_id', '=', orderId)
      .returning(['id', 'store_id', 'product_id', 'quantity', 'order_id'])
      // A check constraint makes every CONFIRMED reservation carry its order.
      .$narrowType<{ order_id: string }>()
      .executeTakeFirst();
    if (!reservation) return 'SKIPPED';
    try {
      await this.settle(reservation);
    } catch (error) {
      this.logger.warn(`settling ${reservationId} failed, the sweeper retries: ${String(error)}`);
    }
    return 'APPLIED';
  }

  // Confirmations whose settle step never committed (a crash, a lost async commit).
  async settleUnsettled(limit: number): Promise<number> {
    const due = await this.db
      .selectFrom('reservations')
      .select(['id', 'store_id', 'product_id', 'quantity', 'order_id'])
      .where('status', '=', 'CONFIRMED')
      .where('stock_settled', '=', false)
      .where('updated_at', '<', sql<Date>`now() - interval '2 seconds'`)
      .orderBy('updated_at')
      .limit(limit)
      .$narrowType<{ order_id: string }>()
      .execute();
    for (const reservation of due) await this.settle(reservation);
    return due.length;
  }

  // One asynchronously committed statement. Claiming the flag in it makes a concurrent settle of
  // the same reservation a no-op.
  private async settle(reservation: ReservationRef & { order_id: string }): Promise<void> {
    await this.moveStock(
      this.db,
      reservation,
      0,
      inventoryEvent('inventory.reservation-confirmed', 0, {
        storeId: reservation.store_id,
        productId: reservation.product_id,
        stock: { available: 0, reserved: 0 },
        reservationId: reservation.id,
        orderId: reservation.order_id,
        quantity: reservation.quantity,
      }),
      { settle: true },
    );
  }

  async release(
    reservationId: string,
    orderId: string,
    reason: Extract<ReleaseReason, 'PAYMENT_FAILED' | 'PAYMENT_TIMEOUT'>,
  ): Promise<TransitionResult> {
    const released = await this.db.transaction().execute(async (trx) => {
      const reservation = await trx
        .updateTable('reservations')
        .set({ status: 'RELEASED', release_reason: reason, updated_at: sql<Date>`now()` })
        .where('id', '=', reservationId)
        .where('status', '=', 'HELD')
        .where('order_id', '=', orderId)
        .returning(['id', 'store_id', 'product_id', 'quantity'])
        .executeTakeFirst();
      if (reservation) await this.returnToStock(trx, reservation, reason);
      return reservation;
    });
    if (!released) return 'SKIPPED';
    this.forgetStock([released]);
    return 'APPLIED';
  }

  // Releases unpaid reservations and holds whose lease ran out. SKIP LOCKED lets several instances sweep at once without blocking on each other's rows or on
  // a reservation that checkout is holding right now.
  async expireDue(limit: number): Promise<number> {
    const expired = await this.db.transaction().execute(async (trx) => {
      const expired = await trx
        .updateTable('reservations')
        .set({
          status: 'RELEASED',
          release_reason: sql<ReleaseReason>`CASE WHEN status = 'HELD' THEN 'PAYMENT_TIMEOUT' ELSE 'EXPIRED' END`,
          updated_at: sql<Date>`now()`,
        })
        .where('status', 'in', ['ACTIVE', 'HELD'])
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('reservations')
            .select('id')
            .where('status', 'in', ['ACTIVE', 'HELD'])
            .where('expires_at', '<=', sql<Date>`now()`)
            .orderBy('expires_at')
            .limit(limit)
            .forUpdate()
            .skipLocked(),
        )
        .returning(['id', 'store_id', 'product_id', 'quantity', 'release_reason'])
        .execute();

      // A fixed order for taking stock-row locks keeps two concurrent sweepers from deadlocking.
      expired.sort(
        (a, b) => a.store_id.localeCompare(b.store_id) || a.product_id.localeCompare(b.product_id),
      );
      // ponytail: one stock update per reservation; aggregate per product if hot-row lock time shows up.
      for (const reservation of expired) {
        await this.returnToStock(trx, reservation, reservation.release_reason ?? 'EXPIRED');
      }
      return expired;
    });
    this.forgetStock(expired);
    return expired.length;
  }

  // After commit, so a concurrent reserve cannot re-learn the pre-release level.
  private forgetStock(reservations: ReservationRef[]): void {
    for (const r of reservations) this.gate.forget(inventoryAggregateId(r.store_id, r.product_id));
  }

  private async returnToStock(
    trx: Transaction<InventoryDatabase>,
    reservation: ReservationRef,
    reason: ReleaseReason,
  ): Promise<void> {
    await this.moveStock(
      trx,
      reservation,
      reservation.quantity,
      inventoryEvent('inventory.reservation-released', 0, {
        storeId: reservation.store_id,
        productId: reservation.product_id,
        stock: { available: 0, reserved: 0 },
        reservationId: reservation.id,
        quantity: reservation.quantity,
        reason,
      }),
    );
  }

  // Takes the units out of reserved (those returned to stock go back to available) and records the
  // event in one statement, as the last one before commit: the hot row stays locked only for that
  // round trip and the commit, not for further statements. The event's version and stock come from
  // the update, overwriting the placeholders. With `settle`, the statement is its own
  // asynchronously committed transaction and only moves stock if it claims the confirmation.
  private async moveStock(
    executor: InventoryDb | Transaction<InventoryDatabase>,
    reservation: ReservationRef,
    returnedToAvailable: number,
    event: InventoryEvent,
    { settle = false } = {},
  ): Promise<void> {
    const { rows } = await sql`
      WITH ${
        settle
          ? sql`${ASYNC_COMMIT}, claimed AS (
        UPDATE inventory.reservations SET stock_settled = true
        WHERE id = ${reservation.id} AND NOT stock_settled
        RETURNING id
      ), `
          : sql``
      } stock AS (
        UPDATE inventory.stock_items
        SET available = available + ${returnedToAvailable},
            reserved = reserved - ${reservation.quantity},
            version = version + 1, updated_at = now()
        WHERE store_id = ${reservation.store_id} AND product_id = ${reservation.product_id}
          ${settle ? sql`AND EXISTS (SELECT FROM claimed) AND EXISTS (SELECT FROM commit_mode)` : sql``}
        RETURNING available, reserved, version
      )
      INSERT INTO inventory.outbox (event_id, topic, message_key, aggregate_version, event_type, envelope)
      SELECT ${event.eventId}, ${INVENTORY_EVENTS_TOPIC}, ${event.aggregateId}, stock.version, ${event.eventType},
             ${JSON.stringify(event)}::jsonb
               || jsonb_build_object('aggregateVersion', stock.version)
               || jsonb_build_object('payload', ${JSON.stringify(event.payload)}::jsonb || jsonb_build_object(
                    'stock', jsonb_build_object('available', stock.available, 'reserved', stock.reserved)))
      FROM stock
      RETURNING 1
    `.execute(executor);
    if (rows.length === 0 && !settle) throw new Error(`no stock row for ${event.aggregateId}`);
  }
}
