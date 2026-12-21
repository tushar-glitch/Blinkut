import { z } from 'zod';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export const errorCodeSchema = z.enum([
  'VALIDATION_FAILED',
  'UNAUTHORIZED',
  'NOT_FOUND',
  'SOLD_OUT',
  'OVERLOADED',
  'RESERVATION_UNAVAILABLE',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_CONFLICT',
  'INVALID_SIGNATURE',
  'INTERNAL',
]);

// RFC 9457 problem details, extended with a stable machine-readable `code`.
export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.int().min(400).max(599),
  code: errorCodeSchema,
  detail: z.string().optional(),
  instance: z.string().optional(),
});

export type ErrorCode = z.infer<typeof errorCodeSchema>;
export type Problem = z.infer<typeof problemSchema>;
