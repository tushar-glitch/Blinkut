import { orderEventSchema, type OrderEvent } from '@blinkut/contracts';
import { runWithCorrelation } from '@blinkut/platform';
import { counter, PoisonMessageError } from '@blinkut/service-kit';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { DATABASE, type NotificationDb } from '../database/database.js';

export const NOTIFIER_GROUP_ID = 'notification-worker';

const sent = counter('notifications_sent_total', 'Notifications sent, by kind', ['kind']);

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export function messageFor(event: OrderEvent): string {
  const order = event.payload.orderId.slice(0, 8);
  switch (event.eventType) {
    case 'order.placed':
      return `Order ${order} placed: ${String(event.payload.quantity)} × ${event.payload.productId} for ${rupees.format(event.payload.amountMinor / 100)}. Waiting for payment.`;
    case 'order.confirmed':
      return `Order ${order} confirmed. Your items are being packed.`;
    case 'order.failed':
      return event.payload.reason === 'PAYMENT_TIMEOUT'
        ? `Order ${order} cancelled: payment did not arrive in time. You have not been charged.`
        : `Order ${order} cancelled: the payment failed. You have not been charged.`;
    case 'order.payment-refunded':
      return `Order ${order}: your late payment of ${rupees.format(event.payload.amountMinor / 100)} is being refunded.`;
  }
}

function parseEvent(value: Buffer | null): OrderEvent | null {
  try {
    const parsed = orderEventSchema.safeParse(JSON.parse(value?.toString() ?? ''));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// The push channel is mocked as a structured log line. The send happens inside the transaction
// that records it: a failed send rolls back and is retried, and a redelivered event finds its row
// and sends nothing. Only a crash between send and commit can repeat a message, so the event id
// goes along as the channel's idempotency key.
@Injectable()
export class NotificationWorker {
  private readonly logger = new Logger(NotificationWorker.name);

  constructor(@Inject(DATABASE) private readonly db: NotificationDb) {}

  async handle(value: Buffer | null): Promise<void> {
    const event = parseEvent(value);
    if (!event) throw new PoisonMessageError('not a valid order event');
    await runWithCorrelation(
      { correlationId: event.correlationId, causationId: event.eventId },
      () => this.notify(event),
    );
  }

  private async notify(event: OrderEvent): Promise<void> {
    const { orderId, userId } = event.payload;
    const message = messageFor(event);
    await this.db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto('notifications')
        .values({
          event_id: event.eventId,
          order_id: orderId,
          user_id: userId,
          kind: event.eventType,
          message,
        })
        .onConflict((oc) => oc.column('event_id').doNothing())
        .executeTakeFirst();
      if (inserted.numInsertedOrUpdatedRows !== 1n) return;
      this.logger.log(`sent ${event.eventType} to ${userId} (key ${event.eventId}): ${message}`);
      sent.labels(event.eventType).inc();
    });
  }
}
