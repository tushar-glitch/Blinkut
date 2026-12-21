import { z } from 'zod';
import { amountMinorSchema, currencySchema } from '../money.js';

export const SIGNATURE_HEADER = 'x-signature';

export const paymentStatusSchema = z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED']);

export const paymentSchema = z.object({
  id: z.string().min(1),
  order_id: z.uuid(),
  amount_minor: amountMinorSchema,
  currency: currencySchema,
  status: paymentStatusSchema,
  failure_reason: z.string().nullable(),
});

export const createPaymentRequestSchema = z.object({
  order_id: z.uuid(),
  amount_minor: amountMinorSchema,
  currency: currencySchema,
});

const webhookBase = z.object({
  id: z.string().min(1),
  created: z.int().positive(),
});

// `type` must agree with the payment's status, so a handler can trust either one.
export const paymentWebhookEventSchema = z.discriminatedUnion('type', [
  webhookBase.extend({
    type: z.literal('payment.succeeded'),
    data: paymentSchema.extend({ status: z.literal('SUCCEEDED') }),
  }),
  webhookBase.extend({
    type: z.literal('payment.failed'),
    data: paymentSchema.extend({ status: z.literal('FAILED') }),
  }),
  webhookBase.extend({
    type: z.literal('payment.refunded'),
    data: paymentSchema.extend({ status: z.literal('REFUNDED') }),
  }),
]);

export type PaymentStatus = z.infer<typeof paymentStatusSchema>;
export type Payment = z.infer<typeof paymentSchema>;
export type CreatePaymentRequest = z.infer<typeof createPaymentRequestSchema>;
export type PaymentWebhookEvent = z.infer<typeof paymentWebhookEventSchema>;
