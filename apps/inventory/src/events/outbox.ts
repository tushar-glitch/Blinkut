import { INVENTORY_EVENTS_TOPIC, type InventoryEvent } from '@blinkut/contracts';
import type { Transaction } from 'kysely';
import type { InventoryDatabase } from '../database/schema.js';

// Must run inside the transaction that made the state change: that is what removes the dual write.
export async function appendToOutbox(
  trx: Transaction<InventoryDatabase>,
  event: InventoryEvent,
): Promise<void> {
  await trx
    .insertInto('outbox')
    .values({
      event_id: event.eventId,
      topic: INVENTORY_EVENTS_TOPIC,
      message_key: event.aggregateId,
      aggregate_version: event.aggregateVersion,
      event_type: event.eventType,
      envelope: JSON.stringify(event),
    })
    .execute();
}
