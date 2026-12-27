import type { Payment, PaymentStatus } from '@blinkut/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { PaymentProviderClient } from '../clients/payment-provider.client.js';
import { CHECKOUT_CONFIG, type CheckoutConfig } from '../config.js';
import { DATABASE, type CheckoutDb } from '../database/database.js';
import type { CheckoutDatabase, OrderRow } from '../database/schema.js';
import { appendOrderEvent } from '../orders/order-events.js';

type Trx = Transaction<CheckoutDatabase>;
type ProviderReport = Pick<Payment, 'id' | 'status'>;

// A payment's status only moves forward; a stale report never undoes a newer one.
const STATUS_RANK: Record<PaymentStatus, number> = {
  PENDING: 0,
  SUCCEEDED: 1,
  FAILED: 1,
  REFUNDED: 2,
};

export type WebhookOutcome = 'APPLIED' | 'DUPLICATE' | 'UNKNOWN_ORDER';

// Steps two and three of the saga. Whatever the provider reports, by webhook or when asked, goes
// through applyPayment under a row lock, so webhooks, retries and sweepers on any instance agree:
// - succeeded in time: CONFIRMED (inventory consumes the held units)
// - failed, or no answer by the payment timeout: FAILED (inventory releases the hold)
// - succeeded after the order failed, or too late to trust the hold: refunded, never confirmed
@Injectable()
export class PaymentSaga {
  private readonly logger = new Logger(PaymentSaga.name);

  constructor(
    @Inject(DATABASE) private readonly db: CheckoutDb,
    private readonly payments: PaymentProviderClient,
    @Inject(CHECKOUT_CONFIG)
    private readonly config: Pick<
      CheckoutConfig,
      'PAYMENT_TIMEOUT_SECONDS' | 'CONFIRM_DEADLINE_SECONDS'
    >,
  ) {}

  async onWebhook(
    eventId: string,
    orderId: string,
    // A provider that does not name the payment refers to the one this order already has.
    report: Omit<ProviderReport, 'id'> & { id?: string | undefined },
  ): Promise<WebhookOutcome> {
    const outcome = await this.db.transaction().execute(async (trx): Promise<WebhookOutcome> => {
      const fresh = await trx
        .insertInto('processed_webhooks')
        .values({ event_id: eventId })
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst();
      if (fresh.numInsertedOrUpdatedRows === 0n) return 'DUPLICATE';
      const order = await this.lock(trx, orderId);
      if (!order) return 'UNKNOWN_ORDER';
      await this.applyPayment(trx, order, {
        id: report.id ?? order.payment_id ?? eventId,
        status: report.status,
      });
      return 'APPLIED';
    });
    if (outcome === 'APPLIED') await this.refundIfOwed(orderId);
    if (outcome === 'UNKNOWN_ORDER')
      this.logger.warn(`webhook ${eventId} for unknown order ${orderId}`);
    return outcome;
  }

  // Unpaid past the timeout: ask the provider before compensating.
  async resolveOverdue(limit: number): Promise<number> {
    const overdue = await this.db
      .selectFrom('orders')
      .select('id')
      .where('status', '=', 'PENDING_PAYMENT')
      .where(
        'created_at',
        '<',
        sql<Date>`now() - make_interval(secs => ${this.config.PAYMENT_TIMEOUT_SECONDS})`,
      )
      .orderBy('created_at')
      .limit(limit)
      .execute();
    for (const { id } of overdue) await this.resolve(id);
    return overdue.length;
  }

  // Failed orders whose payment may still succeed, or already did and is owed back.
  async settleRefunds(limit: number): Promise<number> {
    const owed = await this.db
      .selectFrom('orders')
      .selectAll()
      .where('status', '=', 'FAILED')
      .where('payment_id', 'is not', null)
      .where((eb) =>
        eb.or([
          eb('payment_status', 'is', null),
          eb('payment_status', 'in', ['PENDING', 'SUCCEEDED']),
        ]),
      )
      .orderBy('updated_at')
      .limit(limit)
      .execute();
    for (const order of owed) {
      const report = await this.ask(order);
      if (report) await this.record(order.id, report);
      await this.refundIfOwed(order.id);
    }
    return owed.length;
  }

  private async resolve(orderId: string): Promise<void> {
    const order = await this.db
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', orderId)
      .executeTakeFirst();
    if (order?.status !== 'PENDING_PAYMENT') return;

    const report = await this.ask(order);
    await this.db.transaction().execute(async (trx) => {
      const locked = await this.lock(trx, orderId);
      if (locked?.status !== 'PENDING_PAYMENT') return;
      if (report && report.status !== 'PENDING') {
        await this.applyPayment(trx, locked, report);
      } else {
        // No verdict in time. If the payment succeeds later it is refunded, never confirmed.
        await this.fail(trx, locked, 'PAYMENT_TIMEOUT', report);
      }
    });
    await this.refundIfOwed(orderId);
  }

  // The provider's view of the order's payment, creating it if the first request never landed;
  // undefined if the provider cannot be reached.
  private async ask(order: OrderRow): Promise<ProviderReport | undefined> {
    try {
      if (!order.payment_id) {
        return await this.payments.create({
          order_id: order.id,
          amount_minor: order.amount_minor,
          currency: order.currency,
        });
      }
      // A payment the provider no longer knows can never be charged: nothing to refund.
      return (
        (await this.payments.get(order.payment_id)) ?? { id: order.payment_id, status: 'FAILED' }
      );
    } catch (error) {
      this.logger.warn(`could not ask the provider about order ${order.id}: ${String(error)}`);
      return undefined;
    }
  }

  private async refundIfOwed(orderId: string): Promise<void> {
    const order = await this.db
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', orderId)
      .executeTakeFirst();
    if (order?.status !== 'FAILED' || order.payment_status !== 'SUCCEEDED' || !order.payment_id) {
      return;
    }
    try {
      const refunded = await this.payments.refund(order.payment_id);
      if (refunded) await this.record(orderId, refunded);
    } catch (error) {
      this.logger.warn(`refund for order ${orderId} failed, will retry: ${String(error)}`);
    }
  }

  private record(orderId: string, report: ProviderReport): Promise<void> {
    return this.db.transaction().execute(async (trx) => {
      const order = await this.lock(trx, orderId);
      if (order) await this.applyPayment(trx, order, report);
    });
  }

  private async applyPayment(trx: Trx, order: OrderRow, report: ProviderReport): Promise<void> {
    if (order.payment_status && STATUS_RANK[report.status] <= STATUS_RANK[order.payment_status]) {
      return;
    }
    if (order.status === 'PENDING_PAYMENT') {
      if (report.status === 'SUCCEEDED') {
        if (this.confirmable(order)) await this.confirm(trx, order, report);
        else await this.fail(trx, order, 'PAYMENT_TIMEOUT', report);
        return;
      }
      if (report.status === 'FAILED') {
        await this.fail(trx, order, 'PAYMENT_FAILED', report);
        return;
      }
    }
    const updated = await trx
      .updateTable('orders')
      .set((eb) => ({
        payment_id: report.id,
        payment_status: report.status,
        version: report.status === 'REFUNDED' ? eb('version', '+', 1) : eb.ref('version'),
        updated_at: sql<Date>`now()`,
      }))
      .where('id', '=', order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    if (report.status === 'REFUNDED') {
      await appendOrderEvent(trx, 'order.payment-refunded', updated, {
        paymentId: report.id,
        amountMinor: updated.amount_minor,
        currency: updated.currency,
      });
    }
  }

  // Inventory's hold is a lease; past this deadline it may be gone, so the money goes back.
  private confirmable(order: OrderRow): boolean {
    return Date.now() - order.created_at.getTime() < this.config.CONFIRM_DEADLINE_SECONDS * 1000;
  }

  private async confirm(trx: Trx, order: OrderRow, report: ProviderReport): Promise<void> {
    const updated = await trx
      .updateTable('orders')
      .set((eb) => ({
        status: 'CONFIRMED',
        payment_id: report.id,
        payment_status: report.status,
        version: eb('version', '+', 1),
        updated_at: sql<Date>`now()`,
      }))
      .where('id', '=', order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await appendOrderEvent(trx, 'order.confirmed', updated, { paymentId: report.id });
  }

  private async fail(
    trx: Trx,
    order: OrderRow,
    reason: 'PAYMENT_FAILED' | 'PAYMENT_TIMEOUT',
    report: ProviderReport | undefined,
  ): Promise<void> {
    const updated = await trx
      .updateTable('orders')
      .set((eb) => ({
        status: 'FAILED',
        failure_reason: reason,
        payment_id: report?.id ?? order.payment_id,
        payment_status: report?.status ?? order.payment_status,
        version: eb('version', '+', 1),
        updated_at: sql<Date>`now()`,
      }))
      .where('id', '=', order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await appendOrderEvent(trx, 'order.failed', updated, { reason });
  }

  private lock(trx: Trx, orderId: string): Promise<OrderRow | undefined> {
    return trx
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst();
  }
}
