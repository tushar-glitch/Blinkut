import { z } from 'zod';
import { amountMinorSchema, currencySchema } from '../money.js';
import { eventEnvelopeSchema } from './envelope.js';

// Keyed by orderId: all events of one order stay ordered.
export const ORDER_EVENTS_TOPIC = 'checkout.orders.v1';

export const orderStatusSchema = z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'FAILED']);
export const orderFailureReasonSchema = z.enum(['PAYMENT_FAILED', 'PAYMENT_TIMEOUT']);

const orderRefSchema = z.object({
  orderId: z.uuid(),
  userId: z.string().min(1),
  reservationId: z.uuid(),
});

export const orderPlacedEventSchema = eventEnvelopeSchema(
  'order.placed',
  orderRefSchema.extend({
    storeId: z.string().min(1),
    productId: z.string().min(1),
    quantity: z.int().positive(),
    amountMinor: amountMinorSchema,
    currency: currencySchema,
  }),
);

export const orderConfirmedEventSchema = eventEnvelopeSchema(
  'order.confirmed',
  orderRefSchema.extend({
    paymentId: z.string().min(1),
  }),
);

export const orderFailedEventSchema = eventEnvelopeSchema(
  'order.failed',
  orderRefSchema.extend({
    reason: orderFailureReasonSchema,
  }),
);

// A payment that succeeds after the order already failed is refunded, never confirmed.
export const orderPaymentRefundedEventSchema = eventEnvelopeSchema(
  'order.payment-refunded',
  orderRefSchema.extend({
    paymentId: z.string().min(1),
    amountMinor: amountMinorSchema,
    currency: currencySchema,
  }),
);

export const orderEventSchema = z.discriminatedUnion('eventType', [
  orderPlacedEventSchema,
  orderConfirmedEventSchema,
  orderFailedEventSchema,
  orderPaymentRefundedEventSchema,
]);

export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type OrderFailureReason = z.infer<typeof orderFailureReasonSchema>;
export type OrderPlacedEvent = z.infer<typeof orderPlacedEventSchema>;
export type OrderConfirmedEvent = z.infer<typeof orderConfirmedEventSchema>;
export type OrderFailedEvent = z.infer<typeof orderFailedEventSchema>;
export type OrderPaymentRefundedEvent = z.infer<typeof orderPaymentRefundedEventSchema>;
export type OrderEvent = z.infer<typeof orderEventSchema>;
export type OrderEventType = OrderEvent['eventType'];
