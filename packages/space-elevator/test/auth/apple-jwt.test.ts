import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vite-plus/test';
import { APPLE_AUDIENCE, APPLE_MAX_TTL_SECONDS, signAppleJwt } from '../../src/auth/apple-jwt';

const decodeSegment = (seg: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));

const newKeyPair = () =>
  generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

describe('signAppleJwt', () => {
  it('produces a verifiable ES256 token with the right header and claims', () => {
    const { privateKey, publicKey } = newKeyPair();
    const jwt = signAppleJwt({
      issuerId: 'issuer-123',
      keyId: 'KEY123ABC9',
      privateKeyPem: privateKey,
      issuedAt: 1_000,
    });

    const [headerSeg, payloadSeg, sigSeg] = jwt.split('.');
    expect(headerSeg && payloadSeg && sigSeg).toBeTruthy();

    const header = decodeSegment(headerSeg as string);
    expect(header).toMatchObject({ alg: 'ES256', kid: 'KEY123ABC9', typ: 'JWT' });

    const payload = decodeSegment(payloadSeg as string);
    expect(payload).toMatchObject({
      iss: 'issuer-123',
      iat: 1_000,
      exp: 1_000 + APPLE_MAX_TTL_SECONDS,
      aud: APPLE_AUDIENCE,
    });

    // The signature is raw r||s (JOSE), 64 bytes for P-256.
    const signature = Buffer.from(sigSeg as string, 'base64url');
    expect(signature.length).toBe(64);

    const ok = verify(
      'sha256',
      Buffer.from(`${headerSeg}.${payloadSeg}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      signature,
    );
    expect(ok).toBe(true);
  });

  it('clamps the TTL to Apple’s 20-minute maximum', () => {
    const { privateKey } = newKeyPair();
    const jwt = signAppleJwt({
      issuerId: 'issuer-123',
      keyId: 'KEY123ABC9',
      privateKeyPem: privateKey,
      issuedAt: 0,
      ttlSeconds: 60 * 60, // ask for an hour
    });
    const payload = decodeSegment(jwt.split('.')[1] as string);
    expect(payload.exp).toBe(APPLE_MAX_TTL_SECONDS);
  });

  it('fails on a malformed private key', () => {
    expect(() =>
      signAppleJwt({
        issuerId: 'i',
        keyId: 'k',
        privateKeyPem: 'not a real pem',
        issuedAt: 0,
      }),
    ).toThrow();
  });
});
