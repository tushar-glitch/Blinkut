import type { OrderResponse } from '@blinkut/contracts';
import type { OrderRow } from '../database/schema.js';

export function toOrderResponse(order: OrderRow): OrderResponse {
  return {
    id: order.id,
    status: order.status,
    failure_reason: order.failure_reason,
    reservation_id: order.reservation_id,
    store_id: order.store_id,
    product_id: order.product_id,
    qty: order.quantity,
    amount_minor: order.amount_minor,
    currency: order.currency,
    created_at: order.created_at.toISOString(),
    updated_at: order.updated_at.toISOString(),
  };
}
