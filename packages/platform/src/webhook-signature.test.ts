import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signWebhook, verifyWebhookSignature } from './webhook-signature.js';

const SECRET = 'whsec_aiopen_r2_test';
const BODY = '{"id":"evt_1","type":"payment.succeeded"}';
const NOW = 1_766_000_000;

function hmac(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

describe('signWebhook', () => {
  it('matches the contract: t=<unix>,v1=hex(HMAC-SHA256(secret, "<t>.<raw body>"))', () => {
    expect(signWebhook(SECRET, BODY, NOW)).toBe(
      `t=${String(NOW)},v1=${hmac(SECRET, `${String(NOW)}.${BODY}`)}`,
    );
  });
});

describe('verifyWebhookSignature', () => {
  const header = signWebhook(SECRET, BODY, NOW);

  it('accepts a valid signature', () => {
    expect(verifyWebhookSignature(SECRET, header, BODY, { nowSeconds: NOW })).toEqual({
      valid: true,
      timestamp: NOW,
    });
  });

  it('verifies raw bytes, not a re-serialised body', () => {
    expect(
      verifyWebhookSignature(SECRET, header, Buffer.from(BODY), { nowSeconds: NOW }).valid,
    ).toBe(true);
    const reformatted = JSON.stringify(JSON.parse(BODY), null, 2);
    expect(verifyWebhookSignature(SECRET, header, reformatted, { nowSeconds: NOW })).toEqual({
      valid: false,
      reason: 'MISMATCH',
    });
  });

  it('rejects a wrong secret', () => {
    expect(verifyWebhookSignature('whsec_other', header, BODY, { nowSeconds: NOW })).toEqual({
      valid: false,
      reason: 'MISMATCH',
    });
  });

  it.each([
    ['too old', NOW + 301],
    ['too far in the future', NOW - 301],
  ])('rejects a timestamp %s', (_case, nowSeconds) => {
    expect(verifyWebhookSignature(SECRET, header, BODY, { nowSeconds })).toEqual({
      valid: false,
      reason: 'STALE',
    });
  });

  it('accepts a timestamp at the edge of the tolerance window', () => {
    expect(verifyWebhookSignature(SECRET, header, BODY, { nowSeconds: NOW + 300 }).valid).toBe(
      true,
    );
  });

  it.each([
    ['a missing header', undefined],
    ['an empty header', ''],
    ['no timestamp', `v1=${hmac(SECRET, BODY)}`],
    ['no signature', `t=${String(NOW)}`],
    ['a non-numeric timestamp', `t=abc,v1=${hmac(SECRET, `abc.${BODY}`)}`],
    ['a truncated signature', `t=${String(NOW)},v1=abcd`],
  ])('rejects %s as malformed', (_case, malformed) => {
    expect(verifyWebhookSignature(SECRET, malformed, BODY, { nowSeconds: NOW })).toEqual({
      valid: false,
      reason: 'MALFORMED',
    });
  });

  it('accepts any matching v1 during secret rotation', () => {
    const rotated = `${header},v1=${hmac('whsec_old', `${String(NOW)}.${BODY}`)}`;
    expect(verifyWebhookSignature(SECRET, rotated, BODY, { nowSeconds: NOW }).valid).toBe(true);
  });
});
