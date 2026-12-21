import { describe, expect, it } from 'vitest';
import { inventoryAggregateId, inventoryEventSchema } from './inventory.js';

const EVENT_ID = '0193f0a2-7c1e-7b3a-9f4d-2a6b8c1d3e5f';
const RESERVATION_ID = '0193f0a2-8d2f-7c4b-a05e-3b7c9d2e4f60';
const ORDER_ID = '0193f0a2-9e30-7d5c-b16f-4c8d0e3f5071';

const storeProduct = { storeId: 'store-1', productId: 'product-1' };

function inventoryEvent(eventType: string, payload: Record<string, unknown>) {
  return {
    eventId: EVENT_ID,
    eventType,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: 'inventory',
    correlationId: 'corr-1',
    aggregateId: inventoryAggregateId(storeProduct.storeId, storeProduct.productId),
    aggregateVersion: 7,
    payload: { ...storeProduct, stock: { available: 4, reserved: 1 }, ...payload },
  };
}

describe('inventoryAggregateId', () => {
  it('keys the aggregate by store and product', () => {
    expect(inventoryAggregateId('s1', 'p1')).toBe('s1:p1');
  });
});

describe('inventoryEventSchema', () => {
  it.each([
    ['inventory.stock-adjusted', { reason: 'SEEDED' }],
    [
      'inventory.reservation-created',
      {
        reservationId: RESERVATION_ID,
        userId: 'user-1',
        quantity: 1,
        expiresAt: new Date().toISOString(),
      },
    ],
    [
      'inventory.reservation-confirmed',
      { reservationId: RESERVATION_ID, orderId: ORDER_ID, quantity: 1 },
    ],
    [
      'inventory.reservation-released',
      { reservationId: RESERVATION_ID, quantity: 1, reason: 'EXPIRED' },
    ],
  ])('parses %s', (eventType, payload) => {
    expect(inventoryEventSchema.parse(inventoryEvent(eventType, payload)).eventType).toBe(
      eventType,
    );
  });

  it('rejects an unknown event type', () => {
    expect(inventoryEventSchema.safeParse(inventoryEvent('inventory.unknown', {})).success).toBe(
      false,
    );
  });

  it('rejects negative stock', () => {
    const event = inventoryEvent('inventory.stock-adjusted', {
      reason: 'RESTOCKED',
      stock: { available: -1, reserved: 0 },
    });
    expect(inventoryEventSchema.safeParse(event).success).toBe(false);
  });

  it('rejects an unknown release reason', () => {
    const event = inventoryEvent('inventory.reservation-released', {
      reservationId: RESERVATION_ID,
      quantity: 1,
      reason: 'LOST',
    });
    expect(inventoryEventSchema.safeParse(event).success).toBe(false);
  });

  it('rejects a non-positive reservation quantity', () => {
    const event = inventoryEvent('inventory.reservation-created', {
      reservationId: RESERVATION_ID,
      userId: 'user-1',
      quantity: 0,
      expiresAt: new Date().toISOString(),
    });
    expect(inventoryEventSchema.safeParse(event).success).toBe(false);
  });
});
