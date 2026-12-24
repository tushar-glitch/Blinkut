import { randomUUIDv7 } from 'node:crypto';
import { ORDER_EVENTS_TOPIC, orderEventSchema, type OrderEvent } from '@blinkut/contracts';
import { currentCorrelation } from '@blinkut/platform';
import { counter } from '@blinkut/service-kit';
import type { Transaction } from 'kysely';
import type { CheckoutDatabase, OrderRow } from '../database/schema.js';

type OrderEventType = OrderEvent['eventType'];
type EventOf<T extends OrderEventType> = Extract<OrderEvent, { eventType: T }>;
type ExtraPayload<T extends OrderEventType> = Omit<
  EventOf<T>['payload'],
  'orderId' | 'userId' | 'reservationId'
>;

const orderEvents = counter('order_events_total', 'Order state changes, by event and reason', [
  'event',
  'reason',
]);

// Writes the event for the order's state at `order.version`, in the transaction that produced it.
export async function appendOrderEvent<T extends OrderEventType>(
  trx: Transaction<CheckoutDatabase>,
  eventType: T,
  order: Pick<OrderRow, 'id' | 'user_id' | 'reservation_id' | 'version'>,
  payload: ExtraPayload<T>,
): Promise<void> {
  const correlation = currentCorrelation();
  // Parsing proves the event matches the published contract before it can reach the outbox.
  const event = orderEventSchema.parse({
    eventId: randomUUIDv7(),
    eventType,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: 'checkout',
    correlationId: correlation?.correlationId ?? randomUUIDv7(),
    causationId: correlation?.causationId,
    aggregateId: order.id,
    aggregateVersion: order.version,
    payload: {
      orderId: order.id,
      userId: order.user_id,
      reservationId: order.reservation_id,
      ...payload,
    },
  });

  await trx
    .insertInto('outbox')
    .values({
      event_id: event.eventId,
      topic: ORDER_EVENTS_TOPIC,
      message_key: event.aggregateId,
      aggregate_version: event.aggregateVersion,
      event_type: event.eventType,
      envelope: JSON.stringify(event),
    })
    .execute();
  // Counted when written; the rare rolled-back transaction makes this a slight over-count.
  orderEvents.labels(eventType, 'reason' in event.payload ? event.payload.reason : '').inc();
}
