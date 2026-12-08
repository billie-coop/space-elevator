import { Clock, Context, Duration, Effect, Exit, Layer, Redacted } from 'effect';
import { loadAppleCredentials, normalizePem } from '../config';
import { AuthError, type StoreConfigError } from '../errors';
import { APPLE_MAX_TTL_SECONDS, signAppleJwt } from './apple-jwt';

/**
 * Provides a cached App Store Connect bearer token. Apple tokens live ≤20 min;
 * we re-sign just before expiry. Caching + clock are pure Effect (Ref + Clock),
 * so a test can drive expiry with TestClock without any wall-clock waiting.
 */
export class AppleAuth extends Context.Service<
  AppleAuth,
  { readonly token: Effect.Effect<string, AuthError | StoreConfigError> }
>()('space-elevator/AppleAuth') {}

/** Re-sign this long before the real expiry to avoid edge-of-window 401s. */
const SKEW = Duration.minutes(1);
const TTL = Duration.seconds(APPLE_MAX_TTL_SECONDS);

export const AppleAuthLive = Layer.effect(
  AppleAuth,
  Effect.gen(function* () {
    const sign: Effect.Effect<string, AuthError | StoreConfigError> = Effect.gen(function* () {
      const creds = yield* loadAppleCredentials;
      const issuedAt = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      return yield* Effect.try({
        try: () =>
          signAppleJwt({
            issuerId: creds.issuerId,
            keyId: creds.keyId,
            privateKeyPem: normalizePem(Redacted.value(creds.privateKey)),
            issuedAt,
            ttlSeconds: APPLE_MAX_TTL_SECONDS,
          }),
        catch: (cause) =>
          new AuthError({
            store: 'apple',
            message: 'failed to sign App Store Connect JWT (check the .p8 contents)',
            cause,
          }),
      });
    });

    // Reuse a token until shortly before it expires; never keep a failure.
    const token = yield* Effect.cachedWithTTL(sign, (exit) =>
      Exit.isSuccess(exit) ? Duration.subtract(TTL, SKEW) : Duration.zero,
    );
    return { token };
  }),
);
