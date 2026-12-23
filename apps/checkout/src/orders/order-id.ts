import { createHash } from 'node:crypto';

// The order id is derived from (user, Idempotency-Key), so every retry of one checkout, even after
// a crash between holding the reservation and saving the order, names the same order. Formatted
// as an RFC 9562 version 8 (custom) UUID.
export function orderIdFor(userId: string, idempotencyKey: string): string {
  const bytes = createHash('sha256')
    .update(`${userId}\n${idempotencyKey}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
