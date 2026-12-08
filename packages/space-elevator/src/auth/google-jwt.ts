import { createPrivateKey, sign } from 'node:crypto';

/**
 * Pure RS256 JWT signing for Google service-account OAuth (the "two-legged"
 * JWT-bearer grant). The signed assertion is exchanged for an access token at
 * the token endpoint — that exchange lives in {@link ./GoogleAuth.ts}.
 */

const b64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url');

export const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
export const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
export const GOOGLE_MAX_TTL_SECONDS = 60 * 60;

export interface GoogleJwtParams {
  readonly clientEmail: string;
  /** PEM contents of the service-account RSA private key. */
  readonly privateKeyPem: string;
  readonly issuedAt: number;
  readonly scope?: string;
  readonly audience?: string;
  readonly ttlSeconds?: number;
}

export const signGoogleJwt = (params: GoogleJwtParams): string => {
  const ttl = Math.min(params.ttlSeconds ?? GOOGLE_MAX_TTL_SECONDS, GOOGLE_MAX_TTL_SECONDS);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: params.clientEmail,
    scope: params.scope ?? ANDROID_PUBLISHER_SCOPE,
    aud: params.audience ?? GOOGLE_TOKEN_URI,
    iat: params.issuedAt,
    exp: params.issuedAt + ttl,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = createPrivateKey({ key: params.privateKeyPem, format: 'pem' });
  const signature = sign('RSA-SHA256', Buffer.from(signingInput), key);
  return `${signingInput}.${b64url(signature)}`;
};
