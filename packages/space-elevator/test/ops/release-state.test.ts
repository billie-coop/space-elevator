import { generateKeyPairSync } from 'node:crypto';
import { ConfigProvider, Duration, Effect, Fiber, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect, it } from 'vite-plus/test';
import { AppleAuthLive } from '../../src/auth/AppleAuth';
import { GoogleAuthLive } from '../../src/auth/GoogleAuth';
import { type AscClient, AscClientLive } from '../../src/clients/AscClient';
import { type PlayClient, PlayClientLive } from '../../src/clients/PlayClient';
import { HttpClientTest, type HttpRequest, type HttpResponse } from '../../src/http/HttpClient';
import {
  appleReleaseStatus,
  type LiveStates,
  matchPlayRelease,
  playReleaseStatus,
  readAppleReleaseState,
  readPlayReleaseState,
  releaseApprovedAppleVersion,
  waitUntilLive,
} from '../../src/ops/release-state';
import type { AppleStoreConfig, PlayStoreConfig } from '../../src/schema/store-config';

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

const P = 'RELEASE_LIFECYCLE_STATE_';

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly body?: string | Uint8Array;
}

type Version = { id: string; versionString: string; state: string; platform?: string };

/** App Store Connect and Play as these pieces read them; records every request. */
const makeBackend = (opts: {
  /** The App Store's versions on each successive read; the last one repeats. */
  readonly versionsByPoll?: ReadonlyArray<ReadonlyArray<Version>>;
  /** The phased release state per version id; absent means none (404). */
  readonly phased?: Record<string, string>;
  /** Play's releases on each successive read; the last one repeats. */
  readonly playByPoll?: ReadonlyArray<ReadonlyArray<Record<string, unknown>>>;
}) => {
  const calls: Array<Recorded> = [];
  let appleReads = 0;
  let playReads = 0;
  const nth = <A>(polls: ReadonlyArray<A>, n: number): A | undefined =>
    polls[Math.min(n, polls.length - 1)];
  const handler = (req: HttpRequest): HttpResponse => {
    const { method, url, body } = req;
    calls.push({ method, url, body });
    if (url.includes('oauth2.googleapis.com/token')) {
      return json(200, { access_token: 'ya29.fake', expires_in: 3600, token_type: 'Bearer' });
    }
    if (method === 'GET' && url.includes('/appStoreVersions?')) {
      const versions = nth(opts.versionsByPoll ?? [[]], appleReads++) ?? [];
      return json(200, {
        data: versions.map((v) => ({
          id: v.id,
          attributes: {
            versionString: v.versionString,
            appStoreState: 'DEPRECATED_IGNORED',
            appVersionState: v.state,
            releaseType: 'MANUAL',
            platform: v.platform ?? 'IOS',
          },
        })),
      });
    }
    const phased = /\/v1\/appStoreVersions\/([^/]+)\/appStoreVersionPhasedRelease$/.exec(url);
    if (method === 'GET' && phased) {
      const state = opts.phased?.[phased[1] ?? ''];
      return state
        ? json(200, {
            data: { id: `phased-${phased[1]}`, attributes: { phasedReleaseState: state } },
          })
        : json(404, { errors: [{ status: '404' }] });
    }
    if (method === 'POST' && url.endsWith('/v1/appStoreVersionReleaseRequests')) {
      return json(201, { data: { id: 'rr-1', type: 'appStoreVersionReleaseRequests' } });
    }
    if (method === 'GET' && /\/tracks\/[^/]+\/releases$/.test(url)) {
      return json(200, { releases: nth(opts.playByPoll ?? [[]], playReads++) });
    }
    return json(404, { error: `unhandled ${method} ${url}` });
  };
  return { calls, handler };
};

const layerFor = (handler: (req: HttpRequest) => HttpResponse) =>
  Layer.mergeAll(AscClientLive, PlayClientLive).pipe(
    Layer.provideMerge(Layer.merge(AppleAuthLive, GoogleAuthLive)),
    Layer.provideMerge(HttpClientTest(handler)),
  );

const run = <A, E>(
  program: Effect.Effect<A, E, AscClient | PlayClient>,
  handler: (req: HttpRequest) => HttpResponse,
): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(layerFor(handler)),
      Effect.provideService(ConfigProvider.ConfigProvider, configProvider),
    ),
  );

/** Let in-flight (promise-backed) requests finish before moving test time on. */
const settle = TestClock.withLive(Effect.sleep('25 millis'));

const ios: AppleStoreConfig = {
  bundleId: 'com.example.app',
  appId: 'app-1',
  locales: { 'en-US': { name: 'Example App', description: 'x' } },
};
const android: PlayStoreConfig = {
  packageName: 'com.example.app',
  locales: { 'en-US': { title: 'Example App', shortDescription: 'x', fullDescription: 'x' } },
};

const v = (state: string, extra: Partial<Version> = {}): Version => ({
  id: 'ver-1',
  versionString: '1.29.0',
  state,
  ...extra,
});
const playRelease = (state: string, versionCode = 42, name = `${versionCode} (1.29.0)`) => ({
  releaseName: name,
  track: 'production',
  releaseLifecycleState: `${P}${state}`,
  activeArtifacts: [{ versionCode }],
});

/** Every request that could change a store: anything but a GET, bar Google's token exchange. */
const writes = (calls: ReadonlyArray<Recorded>) =>
  calls.filter((c) => c.method !== 'GET' && !c.url.includes('oauth2.googleapis.com'));

describe('store states', () => {
  it('reads App Store states as release statuses', () => {
    expect(appleReleaseStatus('PENDING_DEVELOPER_RELEASE')).toBe('approved');
    expect(appleReleaseStatus('READY_FOR_DISTRIBUTION')).toBe('live');
    expect(appleReleaseStatus('PENDING_APPLE_RELEASE')).toBe('live');
    expect(appleReleaseStatus('IN_REVIEW')).toBe('not-reviewed');
    expect(appleReleaseStatus('WAITING_FOR_REVIEW')).toBe('not-reviewed');
    expect(appleReleaseStatus('METADATA_REJECTED')).toBe('rejected');
  });

  it('reads Play lifecycle states as release statuses', () => {
    expect(playReleaseStatus(`${P}APPROVED_NOT_PUBLISHED`)).toBe('approved');
    expect(playReleaseStatus(`${P}PUBLISHED`)).toBe('live');
    expect(playReleaseStatus(`${P}IN_REVIEW`)).toBe('not-reviewed');
    expect(playReleaseStatus(`${P}DRAFT`)).toBe('not-reviewed');
    expect(playReleaseStatus(`${P}NOT_APPROVED`)).toBe('rejected');
  });
});

describe('matchPlayRelease', () => {
  const releases = [
    { name: '43 (1.29.1)', state: `${P}IN_REVIEW`, versionCodes: ['43'] },
    { name: '42 (1.29.0)', state: `${P}APPROVED_NOT_PUBLISHED`, versionCodes: ['42'] },
    { name: '41 (11.29.0)', state: `${P}PUBLISHED`, versionCodes: ['41'] },
  ];

  it('matches by versionCode when it is known', () => {
    expect(matchPlayRelease({ releases, versionString: '9.9.9', versionCode: '43' })?.name).toBe(
      '43 (1.29.1)',
    );
  });

  it('matches the version in the release name, not a longer number', () => {
    expect(matchPlayRelease({ releases, versionString: '1.29.0' })?.name).toBe('42 (1.29.0)');
    expect(matchPlayRelease({ releases, versionString: '1.29' })).toBeUndefined();
  });

  it('prefers a published match', () => {
    const twice = [
      { name: '1.29.0 retry', state: `${P}DRAFT`, versionCodes: [] },
      { name: '1.29.0', state: `${P}PUBLISHED`, versionCodes: [] },
    ];
    expect(matchPlayRelease({ releases: twice, versionString: '1.29.0' })?.state).toBe(
      `${P}PUBLISHED`,
    );
  });
});

describe('reading release state', () => {
  it('reads the iOS version, its release type and phased release, with GETs only', async () => {
    const { calls, handler } = makeBackend({
      versionsByPoll: [
        [
          v('READY_FOR_DISTRIBUTION', { id: 'mac-1', platform: 'MAC_OS' }),
          v('PENDING_DEVELOPER_RELEASE'),
        ],
      ],
      phased: { 'ver-1': 'INACTIVE' },
    });
    const state = await run(readAppleReleaseState({ ios, versionString: '1.29.0' }), handler);
    expect(state).toEqual({
      status: 'approved',
      state: 'PENDING_DEVELOPER_RELEASE',
      versionId: 'ver-1',
      releaseType: 'MANUAL',
      phasedRelease: { id: 'phased-ver-1', state: 'INACTIVE' },
    });
    expect(writes(calls)).toEqual([]);
  });

  it('reports an App Store version that does not exist as missing', async () => {
    const { handler } = makeBackend({
      versionsByPoll: [[v('READY_FOR_DISTRIBUTION', { versionString: '1.28.0' })]],
    });
    const state = await run(readAppleReleaseState({ ios, versionString: '1.29.0' }), handler);
    expect(state.status).toBe('missing');
  });

  it("reads Play's production track by default, with GETs only", async () => {
    const { calls, handler } = makeBackend({
      playByPoll: [
        [playRelease('IN_REVIEW', 43, '43 (1.29.1)'), playRelease('APPROVED_NOT_PUBLISHED')],
      ],
    });
    const state = await run(
      readPlayReleaseState({ android, versionString: '1.29.0', versionCode: '42' }),
      handler,
    );
    expect(state).toMatchObject({
      status: 'approved',
      track: 'production',
      release: { name: '42 (1.29.0)', versionCodes: ['42'] },
    });
    expect(
      calls.some((c) => c.url.endsWith('/applications/com.example.app/tracks/production/releases')),
    ).toBe(true);
    expect(writes(calls)).toEqual([]);
  });

  it('reads another track when asked, and reports no match as missing', async () => {
    const { calls, handler } = makeBackend({ playByPoll: [[]] });
    const state = await run(
      readPlayReleaseState({ android, versionString: '1.29.0', track: 'beta' }),
      handler,
    );
    expect(state).toEqual({ status: 'missing', track: 'beta' });
    expect(calls.some((c) => c.url.endsWith('/tracks/beta/releases'))).toBe(true);
  });
});

describe('releaseApprovedAppleVersion', () => {
  it('sends one release request for the approved version', async () => {
    const { calls, handler } = makeBackend({ versionsByPoll: [[v('PENDING_DEVELOPER_RELEASE')]] });
    const r = await run(releaseApprovedAppleVersion({ ios, versionString: '1.29.0' }), handler);
    expect(r.released).toBe(true);
    const sent = writes(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.url).toBe(
      'https://api.appstoreconnect.apple.com/v1/appStoreVersionReleaseRequests',
    );
    expect(JSON.parse(String(sent[0]?.body))).toEqual({
      data: {
        type: 'appStoreVersionReleaseRequests',
        relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'ver-1' } } },
      },
    });
  });

  it('does nothing for a version that is already live', async () => {
    const { calls, handler } = makeBackend({ versionsByPoll: [[v('READY_FOR_DISTRIBUTION')]] });
    const r = await run(releaseApprovedAppleVersion({ ios, versionString: '1.29.0' }), handler);
    expect(r.released).toBe(false);
    expect(writes(calls)).toEqual([]);
  });

  it('refuses a version still in review, sending nothing', async () => {
    const { calls, handler } = makeBackend({ versionsByPoll: [[v('IN_REVIEW')]] });
    const error = await run(
      Effect.flip(releaseApprovedAppleVersion({ ios, versionString: '1.29.0' })),
      handler,
    );
    expect(error._tag).toBe('VersionNotApproved');
    if (error._tag === 'VersionNotApproved') {
      expect(error.store).toBe('apple');
      expect(error.status).toBe('not-reviewed');
      expect(error.message).toContain('IN_REVIEW');
    }
    expect(writes(calls)).toEqual([]);
  });
});

describe('waitUntilLive', () => {
  const wait = (
    handler: (req: HttpRequest) => HttpResponse,
    opts: { minutes: number; polls: number; apple?: boolean; play?: boolean },
    pending: Array<LiveStates> = [],
  ) =>
    run(
      Effect.gen(function* () {
        const fiber = yield* waitUntilLive({
          versionString: '1.29.0',
          ...(opts.apple === false ? {} : { ios }),
          ...(opts.play === false ? {} : { android: { android, versionCode: '42' } }),
          timeout: Duration.minutes(opts.minutes),
          interval: Duration.seconds(30),
          onPending: ({ states }) => Effect.sync(() => pending.push(states)),
        }).pipe(Effect.result, Effect.forkChild);
        for (let i = 0; i < opts.polls; i++) {
          yield* settle;
          yield* TestClock.adjust('30 seconds');
        }
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
      handler,
    );

  it('polls until both stores report the version live', async () => {
    const { calls, handler } = makeBackend({
      versionsByPoll: [[v('PROCESSING_FOR_DISTRIBUTION')], [v('READY_FOR_DISTRIBUTION')]],
      playByPoll: [
        [playRelease('APPROVED_NOT_PUBLISHED')],
        [playRelease('APPROVED_NOT_PUBLISHED')],
        [playRelease('PUBLISHED')],
      ],
    });
    const pending: Array<LiveStates> = [];
    const result = await wait(handler, { minutes: 30, polls: 2 }, pending);
    expect(result._tag).toBe('Success');
    if (result._tag === 'Success') {
      expect(result.success.apple?.status).toBe('live');
      expect(result.success.play?.status).toBe('live');
    }
    expect(pending.map((s) => s.play?.status)).toEqual(['approved', 'approved']);
    expect(writes(calls)).toEqual([]);
  });

  it('waits for one store only when given one', async () => {
    const { calls, handler } = makeBackend({ playByPoll: [[playRelease('PUBLISHED')]] });
    const result = await wait(handler, { minutes: 30, polls: 0, apple: false });
    expect(result._tag).toBe('Success');
    expect(calls.some((c) => c.url.includes('appstoreconnect'))).toBe(false);
  });

  it('times out naming the store still waiting', async () => {
    const { handler } = makeBackend({
      versionsByPoll: [[v('READY_FOR_DISTRIBUTION')]],
      playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED')]],
    });
    const result = await wait(handler, { minutes: 1, polls: 3 });
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure' && result.failure._tag === 'LiveWaitTimeout') {
      expect(result.failure.waiting).toEqual(['google']);
      expect(result.failure.message).toContain('Google Play');
    } else expect.fail('expected LiveWaitTimeout');
  });

  it('stops at once when a store has not passed review', async () => {
    const { handler } = makeBackend({
      versionsByPoll: [[v('PENDING_DEVELOPER_RELEASE')]],
      playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED')], [playRelease('NOT_APPROVED')]],
    });
    const result = await wait(handler, { minutes: 30, polls: 1 });
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure' && result.failure._tag === 'VersionNotApproved') {
      expect(result.failure.store).toBe('google');
      expect(result.failure.status).toBe('rejected');
    } else expect.fail('expected VersionNotApproved');
  });
});
