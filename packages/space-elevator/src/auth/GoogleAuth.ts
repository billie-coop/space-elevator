import { Clock, Context, Duration, Effect, Exit, Layer, Redacted, Schema } from 'effect';
import { loadGoogleCredentials, normalizePem } from '../config';
import { AuthError, type HttpError, type StoreApiError, type StoreConfigError } from '../errors';
import { HttpClient } from '../http/HttpClient';
import { decodeJson } from '../http/json';
import { GOOGLE_TOKEN_URI, signGoogleJwt } from './google-jwt';

/**
 * Provides a cached Google OAuth access token via the service-account
 * JWT-bearer grant: sign an RS256 assertion, POST it to the token endpoint,
 * cache the returned access token until just before `expires_in`.
 */
export class GoogleAuth extends Context.Service<
  GoogleAuth,
  {
    readonly token: Effect.Effect<string, AuthError | StoreConfigError | HttpError | StoreApiError>;
  }
>()('space-elevator/GoogleAuth') {}

/** Fetch a new token this long before the old one expires. */
const SKEW = Duration.minutes(1);

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  expires_in: Schema.Finite,
});

export const GoogleAuthLive = Layer.effect(
  GoogleAuth,
  Effect.gen(function* () {
    const http = yield* HttpClient;
    const fetchToken = Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const creds = yield* loadGoogleCredentials;
      const issuedAt = Math.floor(nowMs / 1000);
      const assertion = yield* Effect.try({
        try: () =>
          signGoogleJwt({
            clientEmail: creds.clientEmail,
            privateKeyPem: normalizePem(Redacted.value(creds.privateKey)),
            issuedAt,
          }),
        catch: (cause) =>
          new AuthError({
            store: 'google',
            message: 'failed to sign Google service-account JWT (check the private_key)',
            cause,
          }),
      });

      const res = yield* http.request({
        method: 'POST',
        url: GOOGLE_TOKEN_URI,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion,
        }).toString(),
      });

      const parsed = yield* decodeJson({
        store: 'google',
        url: GOOGLE_TOKEN_URI,
        res,
        schema: TokenResponse,
      });

      return parsed;
    });

    // Reuse a token until shortly before Google says it expires; never keep a failure.
    const cached = yield* Effect.cachedWithTTL(fetchToken, (exit) =>
      Exit.isSuccess(exit)
        ? Duration.subtract(Duration.seconds(exit.value.expires_in), SKEW)
        : Duration.zero,
    );
    return { token: Effect.map(cached, (t) => t.access_token) };
  }),
);
