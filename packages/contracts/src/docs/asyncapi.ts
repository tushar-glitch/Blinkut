import { eventMetadataSchema } from '../events/envelope.js';
import {
  INVENTORY_EVENTS_TOPIC,
  reservationConfirmedEventSchema,
  reservationCreatedEventSchema,
  reservationReleasedEventSchema,
  stockAdjustedEventSchema,
} from '../events/inventory.js';
import {
  ORDER_EVENTS_TOPIC,
  orderConfirmedEventSchema,
  orderFailedEventSchema,
  orderPaymentRefundedEventSchema,
  orderPlacedEventSchema,
} from '../events/order.js';
import { jsonSchema } from './json-schema.js';
import type { z } from 'zod';

const inventoryEvents: Record<string, [z.ZodType, string]> = {
  'inventory.stock-adjusted': [stockAdjustedEventSchema, 'Stock set by seeding or restocking'],
  'inventory.reservation-created': [reservationCreatedEventSchema, 'Units reserved for a buyer'],
  'inventory.reservation-confirmed': [reservationConfirmedEventSchema, 'Reserved units sold'],
  'inventory.reservation-released': [
    reservationReleasedEventSchema,
    'Reserved units back on sale (expired, payment failed or timed out, cancelled)',
  ],
};

const orderEvents: Record<string, [z.ZodType, string]> = {
  'order.placed': [orderPlacedEventSchema, 'An order holds a reservation and awaits payment'],
  'order.confirmed': [orderConfirmedEventSchema, 'Paid in time; inventory confirms the units'],
  'order.failed': [
    orderFailedEventSchema,
    'Payment failed or timed out; inventory releases the units',
  ],
  'order.payment-refunded': [
    orderPaymentRefundedEventSchema,
    'A payment that landed after the order failed was refunded',
  ],
};

function messages(events: Record<string, [z.ZodType, string]>) {
  return Object.fromEntries(
    Object.entries(events).map(([type, [schema, summary]]) => [
      type,
      {
        name: type,
        title: type,
        summary,
        contentType: 'application/json',
        payload: jsonSchema(schema),
      },
    ]),
  );
}

function refs(channel: string, events: Record<string, unknown>) {
  return Object.keys(events).map((type) => ({ $ref: `#/channels/${channel}/messages/${type}` }));
}

export function buildAsyncApi() {
  return {
    asyncapi: '3.0.0',
    info: {
      title: 'Blinkut Flash Sale events',
      version: '1.0.0',
      description:
        "Published through each service's transactional outbox to Redpanda (Kafka API), at least once. Every event is an envelope (see components.schemas.EventMetadata) with a monotonic aggregateVersion: consumers apply an event only if it is newer than what they hold, which makes redelivery, replay and reordering harmless. Payloads are camelCase.",
    },
    defaultContentType: 'application/json',
    servers: {
      redpanda: { host: 'redpanda:9092', protocol: 'kafka', description: 'Inside the deployment' },
    },
    channels: {
      inventoryEvents: {
        address: INVENTORY_EVENTS_TOPIC,
        description:
          'Every change to a store-product\'s stock. Key: "<storeId>:<productId>", so one product\'s events stay in order on one partition. Each carries the resulting stock level, so any one event is enough to rebuild a projection.',
        messages: messages(inventoryEvents),
      },
      orderEvents: {
        address: ORDER_EVENTS_TOPIC,
        description: 'Every change to an order. Key: orderId.',
        messages: messages(orderEvents),
      },
    },
    operations: {
      publishInventoryEvents: {
        action: 'send',
        channel: { $ref: '#/channels/inventoryEvents' },
        summary: 'inventory publishes; catalog (catalog-stock-projector) consumes',
        messages: refs('inventoryEvents', inventoryEvents),
      },
      publishOrderEvents: {
        action: 'send',
        channel: { $ref: '#/channels/orderEvents' },
        summary: 'checkout publishes; inventory (inventory-order-saga) consumes',
        messages: refs('orderEvents', orderEvents),
      },
    },
    components: { schemas: { EventMetadata: jsonSchema(eventMetadataSchema) } },
  };
}
