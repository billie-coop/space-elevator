import { generateKeyPairSync } from 'node:crypto';
import { ConfigProvider, Effect, Layer } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { AppleAuthLive } from '../../src/auth/AppleAuth';
import { GoogleAuthLive } from '../../src/auth/GoogleAuth';
import { type AscClient, AscClientLive } from '../../src/clients/AscClient';
import { type PlayClient, PlayClientLive } from '../../src/clients/PlayClient';
import { HttpClientTest, type HttpRequest, type HttpResponse } from '../../src/http/HttpClient';
import {
  collectReviews,
  listAppleApps,
  mergePlayReviews,
  postReviewReply,
  validateReviewReply,
} from '../../src/ops/review-report';
import type { Review } from '../../src/ops/reviews';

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
    GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL: 'svc@example.iam.gserviceaccount.com',
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: rsa.privateKey,
  },
});

const json = (status: number, body: unknown): HttpResponse => ({
  status,
  body: JSON.stringify(body),
});

/** App Store reviews for app-1, Play reviews for com.example.app, 404 for any other package. */
const backend =
  (sent: Array<HttpRequest>) =>
  (req: HttpRequest): HttpResponse => {
    const { url, method } = req;
    if (url.includes('oauth2.googleapis.com/token')) {
      return json(200, { access_token: 'ya29.fake-token', expires_in: 3600, token_type: 'Bearer' });
    }
    sent.push(req);
    if (url.endsWith('/v1/apps')) {
      return json(200, {
        data: [
          { id: 'app-1', attributes: { name: 'Example App', bundleId: 'com.example.app' } },
          { id: 'app-2', attributes: { name: null, bundleId: 'com.example.other' } },
        ],
      });
    }
    if (url.includes('/v1/apps/app-1/customerReviews')) {
      return json(200, {
        data: [
          {
            id: 'apple-1',
            attributes: {
              rating: 2,
              title: 'Crashes',
              body: 'It crashed on launch',
              reviewerNickname: 'sam',
              territory: 'USA',
              createdDate: '2026-12-01T10:00:00-08:00',
            },
          },
        ],
      });
    }
    if (url.includes('/applications/com.example.app/reviews?')) {
      return json(200, {
        reviews: [
          {
            reviewId: 'gp-1',
            authorName: 'Alex',
            comments: [
              {
                userComment: {
                  text: 'Works well',
                  starRating: 5,
                  lastModified: { seconds: '1797000000' },
                },
              },
            ],
          },
        ],
      });
    }
    if (url.includes('/applications/') && url.includes('/reviews?')) {
      return json(404, { error: { code: 404, message: 'Package not found' } });
    }
    if (method === 'POST') return json(url.includes('appstoreconnect') ? 201 : 200, {});
    return json(404, { error: `unhandled ${method} ${url}` });
  };

const runWith = <A, E>(
  program: Effect.Effect<A, E, AscClient | PlayClient>,
  sent: Array<HttpRequest> = [],
): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        Layer.mergeAll(AscClientLive, PlayClientLive).pipe(
          Layer.provideMerge(Layer.merge(AppleAuthLive, GoogleAuthLive)),
          Layer.provideMerge(HttpClientTest(backend(sent))),
        ),
      ),
      Effect.provideService(ConfigProvider.ConfigProvider, configProvider),
    ),
  );

const both = { apple: true, google: true };

describe('collectReviews', () => {
  it('reads both stores and lists every review newest first', async () => {
    const report = await runWith(
      collectReviews({ appleId: 'app-1', packageName: 'com.example.app' }, { credentials: both }),
    );
    expect(report.apple.status).toBe('ok');
    expect(report.play.status).toBe('ok');
    expect(report.playHistory).toEqual({ status: 'skipped', reason: 'report files not requested' });
    expect(report.reviews.map((r) => r.id)).toEqual(['gp-1', 'apple-1']);
    expect(report.reviews[1]).toMatchObject({ store: 'apple', rating: 2, author: 'sam' });
  });

  it('reports a failing source and keeps the other store’s reviews', async () => {
    const report = await runWith(
      collectReviews(
        { appleId: 'app-1', packageName: 'com.example.missing' },
        { credentials: both },
      ),
    );
    expect(report.play).toMatchObject({
      status: 'failed',
      error: { tag: 'StoreApiError', status: 404 },
    });
    expect(report.reviews.map((r) => r.id)).toEqual(['apple-1']);
  });

  it('skips a store without credentials or an id, and sends nothing for it', async () => {
    const sent: Array<HttpRequest> = [];
    const report = await runWith(
      collectReviews(
        { packageName: 'com.example.app' },
        { credentials: { apple: true, google: false } },
      ),
      sent,
    );
    expect(report.apple).toEqual({ status: 'skipped', reason: 'no App Store Connect app id' });
    expect(report.play).toEqual({ status: 'skipped', reason: 'no Google Play credentials' });
    expect(report.reviews).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('skips the report files without a bucket', async () => {
    const report = await runWith(
      collectReviews({ packageName: 'com.example.app' }, { credentials: both, historyMonths: 2 }),
    );
    expect(report.playHistory).toEqual({
      status: 'skipped',
      reason: 'no Google Play reports bucket',
    });
  });
});

describe('mergePlayReviews', () => {
  const review = (id: string, hasResponse: boolean, body = ''): Review => ({
    store: 'google',
    id,
    rating: 3,
    body,
    hasResponse,
  });

  it('keeps one of each review, the API’s, replied if either source says so', () => {
    const merged = mergePlayReviews(
      [review('a', false, 'from the API'), review('b', false)],
      [review('a', true, 'from the reports'), review('c', false)],
    );
    expect(merged.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(merged[0]).toMatchObject({ body: 'from the API', hasResponse: true });
  });
});

describe('listAppleApps', () => {
  it('lists each app with its id and bundle id, named by bundle id when unnamed', async () => {
    const apps = await runWith(listAppleApps);
    expect(apps).toEqual([
      { appleId: 'app-1', bundleId: 'com.example.app', name: 'Example App' },
      { appleId: 'app-2', bundleId: 'com.example.other', name: 'com.example.other' },
    ]);
  });
});

describe('replies', () => {
  const fails = (reply: Parameters<typeof validateReviewReply>[0]) =>
    Effect.runPromise(Effect.flip(validateReviewReply(reply)));

  it('refuses an empty reply, a Play reply with no package, and one over Play’s limit', async () => {
    expect((await fails({ store: 'apple', reviewId: 'r', text: '  ' })).message).toBe(
      'the reply is empty',
    );
    expect((await fails({ store: 'google', reviewId: 'r', text: 'Thanks' })).key).toBe('package');
    expect(
      (
        await fails({
          store: 'google',
          reviewId: 'r',
          text: 'x'.repeat(351),
          packageName: 'com.example.app',
        })
      ).message,
    ).toMatch(/351 characters; Google Play takes at most 350/);
  });

  it('posts an App Store reply as a customerReviewResponse', async () => {
    const sent: Array<HttpRequest> = [];
    await runWith(postReviewReply({ store: 'apple', reviewId: 'apple-1', text: 'Thanks!' }), sent);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('https://api.appstoreconnect.apple.com/v1/customerReviewResponses');
  });

  it('posts a Google Play reply to the package’s review', async () => {
    const sent: Array<HttpRequest> = [];
    await runWith(
      postReviewReply({
        store: 'google',
        reviewId: 'gp-1',
        text: 'Thanks!',
        packageName: 'com.example.app',
      }),
      sent,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toMatch(/\/applications\/com\.example\.app\/reviews\/gp-1:reply$/);
    expect(JSON.parse(String(sent[0]?.body))).toEqual({ replyText: 'Thanks!' });
  });
});
