import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vite-plus/test';
import {
  ANDROID_PUBLISHER_SCOPE,
  GOOGLE_TOKEN_URI,
  signGoogleJwt,
} from '../../src/auth/google-jwt';

const decodeSegment = (seg: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));

describe('signGoogleJwt', () => {
  it('produces a verifiable RS256 assertion with service-account claims', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const jwt = signGoogleJwt({
      clientEmail: 'svc@proj.iam.gserviceaccount.com',
      privateKeyPem: privateKey,
      issuedAt: 2_000,
    });

    const [headerSeg, payloadSeg, sigSeg] = jwt.split('.');
    const header = decodeSegment(headerSeg as string);
    expect(header).toMatchObject({ alg: 'RS256', typ: 'JWT' });

    const payload = decodeSegment(payloadSeg as string);
    expect(payload).toMatchObject({
      iss: 'svc@proj.iam.gserviceaccount.com',
      scope: ANDROID_PUBLISHER_SCOPE,
      aud: GOOGLE_TOKEN_URI,
      iat: 2_000,
      exp: 2_000 + 3_600,
    });

    const ok = verify(
      'RSA-SHA256',
      Buffer.from(`${headerSeg}.${payloadSeg}`),
      publicKey,
      Buffer.from(sigSeg as string, 'base64url'),
    );
    expect(ok).toBe(true);
  });
});
