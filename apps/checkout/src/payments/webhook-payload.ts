import { createHash } from 'node:crypto';
import type { PaymentStatus } from '@blinkut/contracts';
import { z } from 'zod';

export interface WebhookReport {
  eventId: string;
  orderId: string;
  paymentId?: string;
  status: PaymentStatus;
}

const UUID = z.uuid();
type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function field(objects: Json[], keys: string[]): string | undefined {
  for (const object of objects) {
    for (const key of keys) {
      const value = object[key];
      if (typeof value === 'string' && value.length > 0) return value;
    }
  }
  return undefined;
}

// Status words providers use, mapped onto ours. Refund and failure are checked before success,
// so "payment_failed" or "refund.succeeded" never read as a success.
export function statusFrom(word: string | undefined): PaymentStatus | undefined {
  const w = word?.toLowerCase();
  if (!w) return undefined;
  if (w.includes('refund')) return 'REFUNDED';
  if (/fail|declin|cancel|error|expire|reject|void/.test(w)) return 'FAILED';
  if (/succe|paid|captur|complet|confirm|approv|settled/.test(w)) return 'SUCCEEDED';
  if (/pend|process|creat|authori|initiat/.test(w)) return 'PENDING';
  return undefined;
}

// Reads a signed payment webhook in our provider's format or in the common shapes of other
// providers: flat ({order_id, status}), nested under `data`, Stripe-like (`data.object` with
// `metadata.order_id`) and Razorpay-like (`payload.payment.entity` with `notes.order_id`). The
// order is found by its id wherever it sits; the status comes from a status field, else from the
// event type. Without an event id, the body's hash dedupes exact redeliveries.
export function readWebhook(body: unknown, raw: Buffer): WebhookReport | undefined {
  if (!isObject(body)) return undefined;
  const containers = [body];
  for (const path of [['data'], ['data', 'object'], ['payload', 'payment', 'entity']]) {
    let node: unknown = body;
    for (const key of path) node = isObject(node) ? node[key] : undefined;
    if (isObject(node)) containers.unshift(node);
  }
  const withMetadata = containers.flatMap((c) =>
    [c.metadata, c.notes].filter(isObject).concat([c]),
  );

  const orderId = field(withMetadata, ['order_id', 'orderId', 'merchant_order_id', 'reference']);
  if (!orderId || !UUID.safeParse(orderId).success) return undefined;

  const statusWord = field(containers, ['status', 'payment_status', 'state']);
  const typeWord = field([body], ['type', 'event', 'event_type', 'eventType']);
  const fromStatus = statusFrom(statusWord);
  const fromType = statusFrom(typeWord);
  // A type and a status that disagree (one says paid, the other failed) are not trusted.
  if (fromStatus && fromType && fromStatus !== fromType && fromType !== 'PENDING') return undefined;
  const status = fromStatus ?? fromType;
  if (!status) return undefined;

  const eventId =
    field([body], ['id', 'event_id', 'eventId']) ??
    `sha256:${createHash('sha256').update(raw).digest('hex')}`;
  const paymentId = field(containers.slice(0, -1), ['id']) ?? field([body], ['payment_id']);
  return { eventId, orderId, paymentId: paymentId === eventId ? undefined : paymentId, status };
}
