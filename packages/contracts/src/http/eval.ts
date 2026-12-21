import { z } from 'zod';

export const evalSetupRequestSchema = z.object({
  store_id: z.string().min(1),
  product_id: z.string().min(1),
  stock: z.int().nonnegative(),
  users: z.int().positive().max(10_000),
});

export const evalSetupResponseSchema = z.object({
  users: z.array(z.object({ id: z.string(), token: z.string() })),
});

export type EvalSetupRequest = z.infer<typeof evalSetupRequestSchema>;
export type EvalSetupResponse = z.infer<typeof evalSetupResponseSchema>;
