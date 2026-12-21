import { z } from 'zod';
import { eventEnvelopeSchema } from './envelope.js';

// One topic per aggregate stream: every inventory event for a store-product shares a partition,
// which is what gives consumers per-product ordering.
export const INVENTORY_EVENTS_TOPIC = 'inventory.events.v1';

export function inventoryAggregateId(storeId: string, productId: string): string {
  return `${storeId}:${productId}`;
}

// Every inventory event carries the resulting stock level, so a projection can be rebuilt
// from any single event without replaying deltas.
const stockLevelSchema = z.object({
  available: z.int().nonnegative(),
  reserved: z.int().nonnegative(),
});

const storeProductSchema = z.object({
  storeId: z.string().min(1),
  productId: z.string().min(1),
  stock: stockLevelSchema,
});

export const stockAdjustedEventSchema = eventEnvelopeSchema(
  'inventory.stock-adjusted',
  storeProductSchema.extend({
    reason: z.enum(['SEEDED', 'RESTOCKED']),
  }),
);

export const reservationCreatedEventSchema = eventEnvelopeSchema(
  'inventory.reservation-created',
  storeProductSchema.extend({
    reservationId: z.uuid(),
    userId: z.string().min(1),
    quantity: z.int().positive(),
    expiresAt: z.iso.datetime(),
  }),
);

export const reservationConfirmedEventSchema = eventEnvelopeSchema(
  'inventory.reservation-confirmed',
  storeProductSchema.extend({
    reservationId: z.uuid(),
    orderId: z.uuid(),
    quantity: z.int().positive(),
  }),
);

export const reservationReleasedEventSchema = eventEnvelopeSchema(
  'inventory.reservation-released',
  storeProductSchema.extend({
    reservationId: z.uuid(),
    quantity: z.int().positive(),
    reason: z.enum(['EXPIRED', 'PAYMENT_FAILED', 'PAYMENT_TIMEOUT', 'CANCELLED']),
  }),
);

export const inventoryEventSchema = z.discriminatedUnion('eventType', [
  stockAdjustedEventSchema,
  reservationCreatedEventSchema,
  reservationConfirmedEventSchema,
  reservationReleasedEventSchema,
]);

export type StockLevel = z.infer<typeof stockLevelSchema>;
export type StockAdjustedEvent = z.infer<typeof stockAdjustedEventSchema>;
export type ReservationCreatedEvent = z.infer<typeof reservationCreatedEventSchema>;
export type ReservationConfirmedEvent = z.infer<typeof reservationConfirmedEventSchema>;
export type ReservationReleasedEvent = z.infer<typeof reservationReleasedEventSchema>;
export type InventoryEvent = z.infer<typeof inventoryEventSchema>;
export type InventoryEventType = InventoryEvent['eventType'];
