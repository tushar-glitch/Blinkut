import { ProblemException } from '@blinkut/service-kit';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InventoryClient } from '../clients/inventory.client.js';
import { PaymentProviderClient } from '../clients/payment-provider.client.js';
import { DATABASE, type CheckoutDb } from '../database/database.js';
import type { OrderRow } from '../database/schema.js';
import { appendOrderEvent } from './order-events.js';
import { orderIdFor } from './order-id.js';

export interface CheckoutCommand {
  userId: string;
  idempotencyKey: string;
  reservationId: string;
}

// Step one of the saga: hold the reservation for a new order, record the order with its
// order.placed event, then ask the provider for payment. Every step is idempotent, so a retried
// request (same Idempotency-Key) resumes wherever the last attempt stopped.
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    @Inject(DATABASE) private readonly db: CheckoutDb,
    private readonly inventory: InventoryClient,
    private readonly payments: PaymentProviderClient,
  ) {}

  async checkout({ userId, idempotencyKey, reservationId }: CheckoutCommand): Promise<OrderRow> {
    const existing = await this.findByKey(userId, idempotencyKey);
    if (existing?.payment_id) return this.replay(existing, reservationId);

    const order = existing ?? (await this.placeOrder(userId, idempotencyKey, reservationId));
    if (order.reservation_id !== reservationId) return this.replay(order, reservationId);
    return order.payment_id ? order : this.requestPayment(order);
  }

  findForUser(orderId: string, userId: string): Promise<OrderRow | undefined> {
    return this.db
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', orderId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
  }

  private async placeOrder(
    userId: string,
    idempotencyKey: string,
    reservationId: string,
  ): Promise<OrderRow> {
    const orderId = orderIdFor(userId, idempotencyKey);
    const held = await this.inventory.hold(reservationId, { user_id: userId, order_id: orderId });
    if (held === 'UNAVAILABLE') {
      // A concurrent request with the same key may have won; otherwise the reservation is gone.
      const raced = await this.findByKey(userId, idempotencyKey);
      if (raced) return raced;
      throw new ProblemException(
        409,
        'RESERVATION_UNAVAILABLE',
        'The reservation has expired, was released or is already being checked out',
      );
    }

    const placed = await this.db.transaction().execute(async (trx) => {
      const order = await trx
        .insertInto('orders')
        .values({
          id: orderId,
          user_id: userId,
          idempotency_key: idempotencyKey,
          reservation_id: reservationId,
          store_id: held.store_id,
          product_id: held.product_id,
          quantity: held.qty,
          amount_minor: held.unit_price_minor * held.qty,
          currency: 'INR',
          status: 'PENDING_PAYMENT',
          failure_reason: null,
          payment_id: null,
          payment_status: null,
        })
        .onConflict((oc) => oc.doNothing())
        .returningAll()
        .executeTakeFirst();
      if (order) {
        await appendOrderEvent(trx, 'order.placed', order, {
          storeId: order.store_id,
          productId: order.product_id,
          quantity: order.quantity,
          amountMinor: order.amount_minor,
          currency: order.currency,
        });
      }
      return order;
    });
    return placed ?? (await this.findByKeyOrThrow(userId, idempotencyKey));
  }

  // Best effort: if the provider is unreachable the order stays PENDING_PAYMENT and the payment
  // sweeper retries before the payment timeout.
  async requestPayment(order: OrderRow): Promise<OrderRow> {
    try {
      const payment = await this.payments.create({
        order_id: order.id,
        amount_minor: order.amount_minor,
        currency: order.currency,
      });
      const updated = await this.db
        .updateTable('orders')
        .set({ payment_id: payment.id, payment_status: payment.status })
        .where('id', '=', order.id)
        .where('payment_id', 'is', null)
        .returningAll()
        .executeTakeFirst();
      return updated ?? order;
    } catch (error) {
      this.logger.warn(`payment request for order ${order.id} failed: ${String(error)}`);
      return order;
    }
  }

  private replay(order: OrderRow, reservationId: string): OrderRow {
    if (order.reservation_id !== reservationId) {
      throw new ProblemException(
        409,
        'IDEMPOTENCY_CONFLICT',
        'This Idempotency-Key was already used for a different reservation',
      );
    }
    return order;
  }

  private findByKey(userId: string, idempotencyKey: string): Promise<OrderRow | undefined> {
    return this.db
      .selectFrom('orders')
      .selectAll()
      .where('user_id', '=', userId)
      .where('idempotency_key', '=', idempotencyKey)
      .executeTakeFirst();
  }

  private async findByKeyOrThrow(userId: string, idempotencyKey: string): Promise<OrderRow> {
    const order = await this.findByKey(userId, idempotencyKey);
    if (!order) throw new Error('order vanished after a conflicting insert');
    return order;
  }
}
