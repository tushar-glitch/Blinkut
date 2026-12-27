import { describe, expect, it } from 'vitest';
import { readWebhook, statusFrom } from './webhook-payload.js';

const orderId = '0190a0b1-0000-8000-8000-000000000001';
const read = (body: unknown) => readWebhook(body, Buffer.from(JSON.stringify(body)));

describe('readWebhook', () => {
  it('reads our provider format', () => {
    expect(
      read({
        id: 'evt_1',
        type: 'payment.succeeded',
        created: 1,
        data: { id: 'pay_1', order_id: orderId, status: 'SUCCEEDED' },
      }),
    ).toEqual({ eventId: 'evt_1', orderId, paymentId: 'pay_1', status: 'SUCCEEDED' });
  });

  it('reads a flat body, deduping by body hash when there is no event id', () => {
    const report = read({ order_id: orderId, status: 'paid' });
    expect(report).toMatchObject({ orderId, status: 'SUCCEEDED', paymentId: undefined });
    expect(report?.eventId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(read({ order_id: orderId, status: 'paid' })?.eventId).toBe(report?.eventId);
  });

  it('reads Stripe-like and Razorpay-like bodies', () => {
    expect(
      read({
        id: 'evt_2',
        type: 'payment_intent.payment_failed',
        data: {
          object: {
            id: 'pi_1',
            status: 'requires_payment_method',
            metadata: { order_id: orderId },
          },
        },
      }),
    ).toEqual({ eventId: 'evt_2', orderId, paymentId: 'pi_1', status: 'FAILED' });
    expect(
      read({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_rz',
              order_id: 'order_x',
              status: 'captured',
              notes: { order_id: orderId },
            },
          },
        },
      }),
    ).toMatchObject({ orderId, paymentId: 'pay_rz', status: 'SUCCEEDED' });
  });

  it('accepts camelCase and an order id under data', () => {
    expect(read({ eventId: 'e3', event: 'payment.success', data: { orderId } })).toMatchObject({
      eventId: 'e3',
      orderId,
      status: 'SUCCEEDED',
    });
  });

  it('rejects bodies without a usable order id or status, or that contradict themselves', () => {
    expect(read({ status: 'paid' })).toBeUndefined();
    expect(read({ order_id: 'not-a-uuid', status: 'paid' })).toBeUndefined();
    expect(read({ order_id: orderId, status: 'mystery' })).toBeUndefined();
    expect(
      read({ order_id: orderId, type: 'payment.failed', status: 'succeeded' }),
    ).toBeUndefined();
    expect(read('nope')).toBeUndefined();
  });
});

describe('statusFrom', () => {
  it('checks refunds and failures before success', () => {
    expect(statusFrom('refund.succeeded')).toBe('REFUNDED');
    expect(statusFrom('payment_failed')).toBe('FAILED');
    expect(statusFrom('CANCELLED')).toBe('FAILED');
    expect(statusFrom('SUCCEEDED')).toBe('SUCCEEDED');
    expect(statusFrom('completed')).toBe('SUCCEEDED');
    expect(statusFrom('pending')).toBe('PENDING');
  });
});
