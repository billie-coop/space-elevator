import { createPrivateKey, sign } from 'node:crypto';

/**
 * Pure ES256 JWT signing for the App Store Connect API. Kept free of Effect so
 * it's trivially unit-testable (sign → verify with the matching public key).
 * The Effect orchestration (Clock-driven `iat`, caching, refresh) lives in
 * {@link ./AppleAuth.ts}.
 *
 * Apple requires: alg ES256, `kid` = Key ID, payload `{ iss, iat, exp, aud }`
 * with `exp` no more than 20 minutes after `iat`, `aud = "appstoreconnect-v1"`.
 */

const b64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url');

export const APPLE_AUDIENCE = 'appstoreconnect-v1';
export const APPLE_MAX_TTL_SECONDS = 20 * 60;

export interface AppleJwtParams {
  readonly issuerId: string;
  readonly keyId: string;
  /** PEM contents of the `.p8` (P-256 EC private key). */
  readonly privateKeyPem: string;
  /** Token issued-at, unix seconds. */
  readonly issuedAt: number;
  /** Defaults to 20 minutes; Apple rejects anything longer. */
  readonly ttlSeconds?: number;
  readonly audience?: string;
}

export const signAppleJwt = (params: AppleJwtParams): string => {
  const ttl = Math.min(params.ttlSeconds ?? APPLE_MAX_TTL_SECONDS, APPLE_MAX_TTL_SECONDS);
  const header = { alg: 'ES256', kid: params.keyId, typ: 'JWT' };
  const payload = {
    iss: params.issuerId,
    iat: params.issuedAt,
    exp: params.issuedAt + ttl,
    aud: params.audience ?? APPLE_AUDIENCE,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = createPrivateKey({ key: params.privateKeyPem, format: 'pem' });
  // `ieee-p1363` yields the raw r||s concatenation JOSE/JWS requires (not DER).
  const signature = sign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${b64url(signature)}`;
};
