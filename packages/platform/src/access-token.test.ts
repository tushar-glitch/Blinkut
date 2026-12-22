import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { issueAccessToken, verifyAccessToken } from './access-token.js';

const secret = 'test-secret-that-is-long-enough-for-hs256';

describe('access tokens', () => {
  it('round-trips the user id', async () => {
    const token = await issueAccessToken(secret, 'user-1', 60);
    expect(await verifyAccessToken(secret, token)).toBe('user-1');
  });

  it('rejects a token signed with another secret', async () => {
    const token = await issueAccessToken('another-secret-that-is-long-enough', 'user-1', 60);
    expect(await verifyAccessToken(secret, token)).toBeNull();
  });

  it('rejects an expired token', async () => {
    const token = await new SignJWT()
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('user-1')
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(secret));
    expect(await verifyAccessToken(secret, token)).toBeNull();
  });

  it('rejects a token without an expiry', async () => {
    const token = await new SignJWT()
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('user-1')
      .sign(new TextEncoder().encode(secret));
    expect(await verifyAccessToken(secret, token)).toBeNull();
  });

  it('rejects an unsigned token', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ sub: 'user-1', exp: 9_999_999_999 })).toString(
      'base64url',
    );
    expect(await verifyAccessToken(secret, `${header}.${body}.`)).toBeNull();
  });

  it('rejects garbage', async () => {
    expect(await verifyAccessToken(secret, 'not-a-token')).toBeNull();
  });
});
