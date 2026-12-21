import { describe, expect, it } from 'vitest';
import { paymentWebhookEventSchema } from './provider.js';

function webhook(type: string, status: string) {
  return {
    id: 'evt_1',
    type,
    created: 1_766_000_000,
    data: {
      id: 'pay_1',
      order_id: '0193f0a2-9e30-7d5c-b16f-4c8d0e3f5071',
      amount_minor: 49_900,
      currency: 'INR',
      status,
      failure_reason: null,
    },
  };
}

describe('paymentWebhookEventSchema', () => {
  it.each([
    ['payment.succeeded', 'SUCCEEDED'],
    ['payment.failed', 'FAILED'],
    ['payment.refunded', 'REFUNDED'],
  ])('accepts %s with status %s', (type, status) => {
    expect(paymentWebhookEventSchema.safeParse(webhook(type, status)).success).toBe(true);
  });

  it('rejects a type that contradicts the payment status', () => {
    expect(
      paymentWebhookEventSchema.safeParse(webhook('payment.succeeded', 'FAILED')).success,
    ).toBe(false);
  });

  it('rejects an unknown event type', () => {
    expect(paymentWebhookEventSchema.safeParse(webhook('payment.disputed', 'FAILED')).success).toBe(
      false,
    );
  });
});
