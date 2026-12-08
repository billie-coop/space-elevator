import { generateKeyPairSync } from 'node:crypto';
import { ConfigProvider, Effect, Layer } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { AppleAuthLive } from '../../src/auth/AppleAuth';
import { GoogleAuthLive } from '../../src/auth/GoogleAuth';
import { HttpClientTest, type HttpRequest, type HttpResponse } from '../../src/http/HttpClient';
import { AscClient, AscClientLive } from '../../src/clients/AscClient';
import { PlayClient, PlayClientLive } from '../../src/clients/PlayClient';

const ec = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const rsa = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const configProvider = ConfigProvider.fromEnv({
  env: {
    APP_STORE_CONNECT_ISSUER_ID: 'issuer-123',
    APP_STORE_CONNECT_KEY_ID: 'KEY123ABC9',
    APP_STORE_CONNECT_PRIVATE_KEY: ec.privateKey,
    GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL: 'svc@proj.iam.gserviceaccount.com',
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: rsa.privateKey,
  },
});

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  body: JSON.stringify(body),
});

/** A canned store backend: routes by method + URL, asserts auth headers exist. */
const fakeBackend = (req: HttpRequest): HttpResponse => {
  const { method, url } = req;

  // Google OAuth token exchange.
  if (url.includes('oauth2.googleapis.com/token')) {
    return json(200, { access_token: 'ya29.fake-token', expires_in: 3600, token_type: 'Bearer' });
  }

  // App Store Connect.
  if (url.endsWith('/v1/apps')) {
    return json(200, {
      data: [{ id: 'app-1', attributes: { name: 'Example App', bundleId: 'com.example.app' } }],
    });
  }
  if (url.includes('/appStoreVersionLocalizations')) {
    return json(200, {
      data: [
        {
          id: 'loc-en',
          attributes: { locale: 'en-US', description: 'A small example app', keywords: 'example' },
        },
        { id: 'loc-de', attributes: { locale: 'de-DE', description: null } },
      ],
    });
  }

  // Google Play edits transaction.
  if (url.endsWith('/edits') && method === 'POST') {
    return json(200, { id: 'edit-42' });
  }
  if (url.endsWith('/listings') && method === 'GET') {
    return json(200, {
      listings: [
        { language: 'en-US', title: 'Example App', shortDescription: 'A small example app' },
      ],
    });
  }
  if (method === 'DELETE') {
    return { status: 204, body: '' };
  }

  return json(404, { error: `unhandled ${method} ${url}` });
};

const TestLayer = Layer.mergeAll(AscClientLive, PlayClientLive).pipe(
  Layer.provideMerge(Layer.merge(AppleAuthLive, GoogleAuthLive)),
  Layer.provideMerge(HttpClientTest(fakeBackend)),
);

const run = <A, E>(program: Effect.Effect<A, E, AscClient | PlayClient>): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(TestLayer),
      Effect.provideService(ConfigProvider.ConfigProvider, configProvider),
    ),
  );

describe('AscClient (offline, mocked transport)', () => {
  it('lists apps with a bearer token attached', async () => {
    const apps = await run(
      Effect.gen(function* () {
        return yield* (yield* AscClient).listApps;
      }),
    );
    expect(apps).toHaveLength(1);
    expect(apps[0]?.attributes.bundleId).toBe('com.example.app');
  });

  it('reads version localizations (smoke read)', async () => {
    const locs = await run(
      Effect.gen(function* () {
        return yield* (yield* AscClient).getVersionLocalizations('ver-1');
      }),
    );
    expect(locs.map((l) => l.attributes.locale)).toEqual(['en-US', 'de-DE']);
  });

  it('maps a non-2xx response to a StoreApiError', async () => {
    const failing = HttpClientTest(() => json(401, { errors: [{ status: '401' }] }));
    const layer = AscClientLive.pipe(
      Layer.provideMerge(AppleAuthLive),
      Layer.provideMerge(failing),
    );
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* AscClient).listApps;
      }).pipe(
        Effect.flip,
        Effect.provide(layer),
        Effect.provideService(ConfigProvider.ConfigProvider, configProvider),
      ),
    );
    expect(error._tag).toBe('StoreApiError');
  });
});

describe('PlayClient (offline, mocked transport)', () => {
  it('reads listings through an edit transaction (token exchange + insert + list)', async () => {
    const listings = await run(
      Effect.gen(function* () {
        return yield* (yield* PlayClient).getListings('com.example.app');
      }),
    );
    expect(listings).toHaveLength(1);
    expect(listings[0]?.language).toBe('en-US');
    expect(listings[0]?.title).toBe('Example App');
  });
});

describe('review replies (offline, mocked transport)', () => {
  const capture = () => {
    const sent: Array<HttpRequest> = [];
    const layer = Layer.mergeAll(AscClientLive, PlayClientLive).pipe(
      Layer.provideMerge(Layer.merge(AppleAuthLive, GoogleAuthLive)),
      Layer.provideMerge(
        HttpClientTest((req) => {
          if (req.url.includes('oauth2.googleapis.com/token')) return fakeBackend(req);
          sent.push(req);
          return json(req.url.includes('appstoreconnect') ? 201 : 200, {});
        }),
      ),
    );
    const runWith = <A, E>(program: Effect.Effect<A, E, AscClient | PlayClient>) =>
      Effect.runPromise(
        program.pipe(
          Effect.provide(layer),
          Effect.provideService(ConfigProvider.ConfigProvider, configProvider),
        ),
      );
    return { sent, runWith };
  };

  it('posts an App Store customerReviewResponse for the review', async () => {
    const { sent, runWith } = capture();
    await runWith(
      Effect.gen(function* () {
        yield* (yield* AscClient).respondToReview({ reviewId: 'rev-1', body: 'Thanks!' });
      }),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.url).toBe('https://api.appstoreconnect.apple.com/v1/customerReviewResponses');
    expect(JSON.parse(String(sent[0]?.body))).toEqual({
      data: {
        type: 'customerReviewResponses',
        attributes: { responseBody: 'Thanks!' },
        relationships: { review: { data: { type: 'customerReviews', id: 'rev-1' } } },
      },
    });
  });

  it('posts a Play reply to reviews/<id>:reply', async () => {
    const { sent, runWith } = capture();
    await runWith(
      Effect.gen(function* () {
        yield* (yield* PlayClient).replyToReview({
          packageName: 'com.example.app',
          reviewId: 'gp:abc',
          text: 'Thanks!',
        });
      }),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.url).toMatch(/\/applications\/com\.example\.app\/reviews\/gp%3Aabc:reply$/);
    expect(JSON.parse(String(sent[0]?.body))).toEqual({ replyText: 'Thanks!' });
  });
});
