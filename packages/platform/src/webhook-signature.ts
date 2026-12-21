import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_TOLERANCE_SECONDS = 300;
const HEX_SHA256 = /^[0-9a-f]{64}$/i;

export type SignatureVerification =
  { valid: true; timestamp: number } | { valid: false; reason: 'MALFORMED' | 'STALE' | 'MISMATCH' };

export interface VerifyOptions {
  nowSeconds?: number;
  toleranceSeconds?: number;
}

function computeSignature(secret: string, timestamp: number, rawBody: string | Buffer): string {
  return createHmac('sha256', secret)
    .update(`${String(timestamp)}.`)
    .update(rawBody)
    .digest('hex');
}

export function signWebhook(secret: string, rawBody: string | Buffer, timestamp: number): string {
  return `t=${String(timestamp)},v1=${computeSignature(secret, timestamp, rawBody)}`;
}

export function verifyWebhookSignature(
  secret: string,
  header: string | undefined,
  rawBody: string | Buffer,
  options: VerifyOptions = {},
): SignatureVerification {
  let timestamp: number | undefined;
  const candidates: string[] = [];
  for (const part of (header ?? '').split(',')) {
    const [key, value] = part.trim().split('=', 2);
    if (key === 't' && value !== undefined && /^\d+$/.test(value)) timestamp = Number(value);
    // Several v1 entries are allowed so the secret can be rotated without downtime.
    if (key === 'v1' && value !== undefined && HEX_SHA256.test(value)) candidates.push(value);
  }
  if (timestamp === undefined || candidates.length === 0) {
    return { valid: false, reason: 'MALFORMED' };
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > (options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) {
    return { valid: false, reason: 'STALE' };
  }

  const expected = Buffer.from(computeSignature(secret, timestamp, rawBody), 'hex');
  const matches = candidates.some((candidate) =>
    timingSafeEqual(Buffer.from(candidate, 'hex'), expected),
  );
  return matches ? { valid: true, timestamp } : { valid: false, reason: 'MISMATCH' };
}
