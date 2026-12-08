import { generateKeyPairSync } from 'node:crypto';
import { ConfigProvider, Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect, it } from 'vite-plus/test';
import { AppleAuth, AppleAuthLive } from '../../src/auth/AppleAuth';

const { privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const configProvider = ConfigProvider.fromEnv({
  env: {
    APP_STORE_CONNECT_ISSUER_ID: 'issuer-123',
    APP_STORE_CONNECT_KEY_ID: 'KEY123ABC9',
    APP_STORE_CONNECT_PRIVATE_KEY: privateKey,
  },
});

const run = <A, E>(program: Effect.Effect<A, E, AppleAuth>): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(Layer.merge(AppleAuthLive, TestClock.layer())),
      Effect.provideService(ConfigProvider.ConfigProvider, configProvider),
    ),
  );

describe('AppleAuth', () => {
  it('caches the token within the validity window and re-signs after expiry', async () => {
    const program = Effect.gen(function* () {
      const auth = yield* AppleAuth;
      const t1 = yield* auth.token;
      yield* TestClock.adjust('5 minutes');
      const t2 = yield* auth.token; // still inside the 20-min window → cached
      yield* TestClock.adjust('15 minutes'); // now past the refresh threshold
      const t3 = yield* auth.token; // re-signed
      return { t1, t2, t3 };
    });

    const { t1, t2, t3 } = await run(program);
    expect(t2).toBe(t1);
    expect(t3).not.toBe(t1);
  });

  it('surfaces a StoreConfigError when credentials are absent', async () => {
    const program = Effect.gen(function* () {
      const auth = yield* AppleAuth;
      return yield* auth.token;
    }).pipe(Effect.flip);

    const error = await Effect.runPromise(
      program.pipe(
        Effect.provide(Layer.merge(AppleAuthLive, TestClock.layer())),
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: {} })),
      ),
    );
    expect(error._tag).toBe('StoreConfigError');
  });
});
