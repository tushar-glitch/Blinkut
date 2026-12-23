import { z } from 'zod';
import { amountMinorSchema } from '../money.js';

// Service-to-service API; never routed by the public gateway.
export const INTERNAL_TOKEN_HEADER = 'x-internal-token';

export const holdReservationRequestSchema = z.object({
  user_id: z.string().min(1),
  order_id: z.uuid(),
});

export const holdReservationResponseSchema = z.object({
  reservation_id: z.uuid(),
  store_id: z.string(),
  product_id: z.string(),
  qty: z.int().positive(),
  unit_price_minor: amountMinorSchema,
});

export type HoldReservationRequest = z.infer<typeof holdReservationRequestSchema>;
export type HoldReservationResponse = z.infer<typeof holdReservationResponseSchema>;
