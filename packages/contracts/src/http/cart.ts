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

// Fulfil from the nearest store that has stock: the buyer's location instead of a store.
export const reserveNearestRequestSchema = z.object({
  product_id: z.string().min(1),
  qty: z.int().positive().max(10).default(1),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const reserveNearestResponseSchema = reserveResponseSchema.extend({
  store_id: z.string(),
  distance_km: z.number().nonnegative(),
});

export type ReserveNearestRequest = z.infer<typeof reserveNearestRequestSchema>;
export type ReserveNearestResponse = z.infer<typeof reserveNearestResponseSchema>;
