import { randomUUIDv7 } from 'node:crypto';
import { inventoryAggregateId, type InventoryEvent } from '@blinkut/contracts';
import { currentCorrelation } from '@blinkut/platform';

type InventoryEventType = InventoryEvent['eventType'];
type EventOf<T extends InventoryEventType> = Extract<InventoryEvent, { eventType: T }>;

export function inventoryEvent<T extends InventoryEventType>(
  eventType: T,
  aggregateVersion: number,
  payload: EventOf<T>['payload'],
): EventOf<T> {
  const correlation = currentCorrelation();
  return {
    eventId: randomUUIDv7(),
    eventType,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: 'inventory',
    correlationId: correlation?.correlationId ?? randomUUIDv7(),
    causationId: correlation?.causationId,
    aggregateId: inventoryAggregateId(payload.storeId, payload.productId),
    aggregateVersion,
    payload,
  } as EventOf<T>;
}
