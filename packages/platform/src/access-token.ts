import { jwtVerify, SignJWT } from 'jose';

const ALGORITHM = 'HS256';
const encoder = new TextEncoder();

export function issueAccessToken(
  secret: string,
  userId: string,
  ttlSeconds: number,
): Promise<string> {
  return new SignJWT()
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${String(ttlSeconds)}s`)
    .sign(encoder.encode(secret));
}

// Returns the user id, or null for any token that is malformed, expired or not signed by us.
export async function verifyAccessToken(secret: string, token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, encoder.encode(secret), {
      algorithms: [ALGORITHM],
      requiredClaims: ['sub', 'exp'],
    });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}
