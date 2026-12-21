import { describe, expect, it } from 'vitest';
import { orderEventSchema } from './order.js';

const ORDER_ID = '0193f0a2-9e30-7d5c-b16f-4c8d0e3f5071';
const RESERVATION_ID = '0193f0a2-8d2f-7c4b-a05e-3b7c9d2e4f60';

function orderEvent(eventType: string, payload: Record<string, unknown>) {
  return {
    eventId: '0193f0a2-7c1e-7b3a-9f4d-2a6b8c1d3e5f',
    eventType,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: 'checkout',
    correlationId: 'corr-1',
    aggregateId: ORDER_ID,
    aggregateVersion: 1,
    payload: { orderId: ORDER_ID, userId: 'user-1', reservationId: RESERVATION_ID, ...payload },
  };
}

describe('orderEventSchema', () => {
  it.each([
    [
      'order.placed',
      {
        storeId: 'store-1',
        productId: 'product-1',
        quantity: 1,
        amountMinor: 49_900,
        currency: 'INR',
      },
    ],
    ['order.confirmed', { paymentId: 'pay_1' }],
    ['order.failed', { reason: 'PAYMENT_TIMEOUT' }],
    ['order.payment-refunded', { paymentId: 'pay_1', amountMinor: 49_900, currency: 'INR' }],
  ])('parses %s', (eventType, payload) => {
    expect(orderEventSchema.parse(orderEvent(eventType, payload)).eventType).toBe(eventType);
  });

  it.each([
    ['a fractional amount', { amountMinor: 499.5 }],
    ['a foreign currency', { currency: 'USD' }],
  ])('rejects an order with %s', (_case, override) => {
    const event = orderEvent('order.placed', {
      storeId: 'store-1',
      productId: 'product-1',
      quantity: 1,
      amountMinor: 49_900,
      currency: 'INR',
      ...override,
    });
    expect(orderEventSchema.safeParse(event).success).toBe(false);
  });

  it('rejects an unknown failure reason', () => {
    expect(
      orderEventSchema.safeParse(orderEvent('order.failed', { reason: 'BORED' })).success,
    ).toBe(false);
  });
});
