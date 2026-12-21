import { z } from 'zod';

export const reserveRequestSchema = z.object({
  store_id: z.string().min(1),
  product_id: z.string().min(1),
  qty: z.int().positive(),
});

export const reserveResponseSchema = z.object({
  reservation_id: z.uuid(),
  expires_at: z.iso.datetime(),
});

export type ReserveRequest = z.infer<typeof reserveRequestSchema>;
export type ReserveResponse = z.infer<typeof reserveResponseSchema>;
