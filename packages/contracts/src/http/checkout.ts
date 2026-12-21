import { z } from 'zod';
import { orderFailureReasonSchema, orderStatusSchema } from '../events/order.js';
import { amountMinorSchema, currencySchema } from '../money.js';

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
export const idempotencyKeySchema = z.string().min(1).max(255);

export const checkoutRequestSchema = z.object({
  reservation_id: z.uuid(),
});

export const orderResponseSchema = z.object({
  id: z.uuid(),
  status: orderStatusSchema,
  failure_reason: orderFailureReasonSchema.nullable(),
  reservation_id: z.uuid(),
  store_id: z.string(),
  product_id: z.string(),
  qty: z.int().positive(),
  amount_minor: amountMinorSchema,
  currency: currencySchema,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;
export type OrderResponse = z.infer<typeof orderResponseSchema>;
