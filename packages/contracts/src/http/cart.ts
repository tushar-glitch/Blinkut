import { z } from 'zod';

export const reserveRequestSchema = z.object({
  store_id: z.string().min(1),
  product_id: z.string().min(1),
  // Per-request cap keeps one buyer from draining a flash-sale item in a single call.
  qty: z.int().positive().max(10).default(1),
});

export const reserveResponseSchema = z.object({
  reservation_id: z.uuid(),
  expires_at: z.iso.datetime(),
});

export type ReserveRequest = z.infer<typeof reserveRequestSchema>;
export type ReserveResponse = z.infer<typeof reserveResponseSchema>;
