import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ConfigProvider, Duration, Effect, Fiber, Layer, Option } from 'effect';
import { TestClock } from 'effect/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { AppleAuthLive } from '../../src/auth/AppleAuth';
import { GoogleAuthLive } from '../../src/auth/GoogleAuth';
import { goLiveProgram } from '../../src/cli/go-live';
import { type AscClient, AscClientLive } from '../../src/clients/AscClient';
import { type PlayClient, PlayClientLive } from '../../src/clients/PlayClient';
import { HttpClientTest, type HttpRequest, type HttpResponse } from '../../src/http/HttpClient';
import {
  appleGoLiveStatus,
  checkGoLive,
  matchPlayRelease,
  planGoLive,
  playGoLiveStatus,
  releaseAppleVersion,
  waitForPlayPublished,
} from '../../src/ops/go-live';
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

const env = {
  APP_STORE_CONNECT_ISSUER_ID: 'issuer-123',
  APP_STORE_CONNECT_KEY_ID: 'KEY123ABC9',
  APP_STORE_CONNECT_PRIVATE_KEY: ec.privateKey,
  GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL: 'svc@example.iam.gserviceaccount.com',
  GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: rsa.privateKey,
};
const configProvider = ConfigProvider.fromEnv({ env });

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

/** App Store Connect and Play as go-live reads them; records every request. */
const makeBackend = (opts: {
  readonly versions?: ReadonlyArray<{
    id: string;
    versionString: string;
    state: string;
    platform?: string;
  }>;
  /** The phased release per version id; absent means none (404). */
  readonly phased?: Record<string, string>;
  /** Play's releases on each successive read; the last one repeats. */
  readonly playByPoll?: ReadonlyArray<ReadonlyArray<Record<string, unknown>>>;
}) => {
  const calls: Array<Recorded> = [];
  let playReads = 0;
  const handler = (req: HttpRequest): HttpResponse => {
    const { method, url, body } = req;
    calls.push({ method, url, body });
    if (url.includes('oauth2.googleapis.com/token')) {
      return json(200, { access_token: 'ya29.fake', expires_in: 3600, token_type: 'Bearer' });
    }
    if (method === 'GET' && url.includes('/v1/apps?filter[bundleId]=')) {
      return json(200, { data: [{ id: 'app-1', attributes: { bundleId: 'com.example.myapp' } }] });
    }
    if (method === 'GET' && url.includes('/appStoreVersions?')) {
      return json(200, {
        data: (opts.versions ?? []).map((v) => ({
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
      const polls = opts.playByPoll ?? [[]];
      const releases = polls[Math.min(playReads, polls.length - 1)];
      playReads++;
      return json(200, { releases });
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

const playRelease = (state: string, versionCode = 42, name = `${versionCode} (1.29.0)`) => ({
  releaseName: name,
  track: 'production',
  releaseLifecycleState: `${P}${state}`,
  activeArtifacts: [{ versionCode }],
});

/** Every request that could change a store: anything but a GET, bar Google's token exchange. */
const writes = (calls: ReadonlyArray<Recorded>) =>
  calls.filter((c) => c.method !== 'GET' && !c.url.includes('oauth2.googleapis.com'));

const plan = (handler: (req: HttpRequest) => HttpResponse, creds = { apple: true, google: true }) =>
  run(
    planGoLive({
      versionString: '1.29.0',
      ios,
      android,
      appleCreds: creds.apple,
      googleCreds: creds.google,
      versionCode: '42',
    }),
    handler,
  );

describe('store states', () => {
  it('reads App Store states as go-live statuses', () => {
    expect(appleGoLiveStatus('PENDING_DEVELOPER_RELEASE')).toBe('ready');
    expect(appleGoLiveStatus('READY_FOR_DISTRIBUTION')).toBe('released');
    expect(appleGoLiveStatus('PENDING_APPLE_RELEASE')).toBe('released');
    expect(appleGoLiveStatus('IN_REVIEW')).toBe('not-reviewed');
    expect(appleGoLiveStatus('WAITING_FOR_REVIEW')).toBe('not-reviewed');
    expect(appleGoLiveStatus('METADATA_REJECTED')).toBe('rejected');
  });

  it('reads Play lifecycle states as go-live statuses', () => {
    expect(playGoLiveStatus(`${P}APPROVED_NOT_PUBLISHED`)).toBe('ready');
    expect(playGoLiveStatus(`${P}PUBLISHED`)).toBe('released');
    expect(playGoLiveStatus(`${P}IN_REVIEW`)).toBe('not-reviewed');
    expect(playGoLiveStatus(`${P}DRAFT`)).toBe('not-reviewed');
    expect(playGoLiveStatus(`${P}NOT_APPROVED`)).toBe('rejected');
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

describe('planGoLive and checkGoLive', () => {
  it('reads both stores with GETs only, and lets an approved version through', async () => {
    const { calls, handler } = makeBackend({
      versions: [
        {
          id: 'mac-1',
          versionString: '1.29.0',
          state: 'READY_FOR_DISTRIBUTION',
          platform: 'MAC_OS',
        },
        { id: 'ver-1', versionString: '1.29.0', state: 'PENDING_DEVELOPER_RELEASE' },
      ],
      phased: { 'ver-1': 'INACTIVE' },
      playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED')]],
    });
    const p = await plan(handler);

    expect(p.apple).toMatchObject({
      status: 'ready',
      versionId: 'ver-1',
      releaseType: 'MANUAL',
      phasedRelease: { id: 'phased-ver-1', state: 'INACTIVE' },
    });
    expect(p.play).toMatchObject({ status: 'ready', track: 'production' });
    expect(await Effect.runPromise(checkGoLive(p))).toEqual({ apple: true, play: true });
    expect(writes(calls)).toEqual([]);
    expect(calls.some((c) => c.url.endsWith('/tracks/production/releases'))).toBe(true);
  });

  it('refuses while Play is still in review, naming the store', async () => {
    const { handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'PENDING_DEVELOPER_RELEASE' }],
      playByPoll: [[playRelease('IN_REVIEW')]],
    });
    const error = await Effect.runPromise(Effect.flip(checkGoLive(await plan(handler))));
    expect(error._tag).toBe('NotReadyToGoLive');
    expect(error.message).toContain('Google Play');
    expect(error.message).toContain('IN_REVIEW');
    expect(error.message).not.toContain('App Store');
  });

  it('refuses a version the App Store has no record of', async () => {
    const { handler } = makeBackend({
      versions: [{ id: 'ver-0', versionString: '1.28.0', state: 'READY_FOR_DISTRIBUTION' }],
      playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED')]],
    });
    const error = await Effect.runPromise(Effect.flip(checkGoLive(await plan(handler))));
    expect(error.message).toContain('App Store: no such version');
  });

  it("refuses when a store's credentials are absent, and doesn't call it", async () => {
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'PENDING_DEVELOPER_RELEASE' }],
    });
    const p = await plan(handler, { apple: true, google: false });
    expect(p.play?.status).toBe('unknown');
    expect(calls.some((c) => c.url.includes('androidpublisher'))).toBe(false);
    const error = await Effect.runPromise(Effect.flip(checkGoLive(p)));
    expect(error.message).toContain('credentials absent');
  });

  it('has nothing to do once both stores have released it', async () => {
    const { handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'READY_FOR_DISTRIBUTION' }],
      playByPoll: [[playRelease('PUBLISHED')]],
    });
    expect(await Effect.runPromise(checkGoLive(await plan(handler)))).toEqual({
      apple: false,
      play: false,
    });
  });

  it('checks only the store asked for', async () => {
    const { handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'PENDING_DEVELOPER_RELEASE' }],
      playByPoll: [[playRelease('IN_REVIEW')]],
    });
    const p = await run(
      planGoLive({ versionString: '1.29.0', ios, appleCreds: true, googleCreds: true }),
      handler,
    );
    expect(p.play).toBeUndefined();
    expect(await Effect.runPromise(checkGoLive(p))).toEqual({ apple: true, play: false });
  });
});

describe('releaseAppleVersion', () => {
  it('sends one release request for the waiting version', async () => {
    const { calls, handler } = makeBackend({});
    await run(releaseAppleVersion({ status: 'ready', versionId: 'ver-1' }), handler);
    expect(writes(calls)).toHaveLength(1);
    const [request] = writes(calls);
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(
      'https://api.appstoreconnect.apple.com/v1/appStoreVersionReleaseRequests',
    );
    expect(JSON.parse(String(request?.body))).toEqual({
      data: {
        type: 'appStoreVersionReleaseRequests',
        relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: 'ver-1' } } },
      },
    });
  });

  it('sends nothing for a version that is already released', async () => {
    const { calls, handler } = makeBackend({});
    await run(releaseAppleVersion({ status: 'released', versionId: 'ver-1' }), handler);
    expect(calls).toEqual([]);
  });
});

describe('waitForPlayPublished', () => {
  const wait = (handler: (req: HttpRequest) => HttpResponse, minutes: number, polls: number) =>
    run(
      Effect.gen(function* () {
        const fiber = yield* waitForPlayPublished({
          android,
          versionString: '1.29.0',
          versionCode: '42',
          timeout: Duration.minutes(minutes),
          interval: Duration.seconds(30),
        }).pipe(Effect.result, Effect.forkChild);
        for (let i = 0; i < polls; i++) {
          yield* settle;
          yield* TestClock.adjust('30 seconds');
        }
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
      handler,
    );

  it('polls until Play reports the release published', async () => {
    const { calls, handler } = makeBackend({
      playByPoll: [
        [playRelease('APPROVED_NOT_PUBLISHED')],
        [playRelease('APPROVED_NOT_PUBLISHED')],
        [playRelease('PUBLISHED')],
      ],
    });
    const result = await wait(handler, 30, 2);
    expect(result._tag).toBe('Success');
    expect(calls.filter((c) => c.url.endsWith('/releases'))).toHaveLength(3);
    expect(writes(calls)).toEqual([]);
  });

  it('times out when nobody publishes it', async () => {
    const { handler } = makeBackend({ playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED')]] });
    const result = await wait(handler, 1, 3);
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure') {
      expect(result.failure._tag).toBe('PlayPublishWaitTimeout');
      expect(result.failure.message).toContain('Publish changes');
    }
  });

  it('stops at once if the release leaves the approved state', async () => {
    const { handler } = makeBackend({
      playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED')], [playRelease('NOT_APPROVED')]],
    });
    const result = await wait(handler, 30, 1);
    expect(result._tag).toBe('Failure');
    if (result._tag === 'Failure') expect(result.failure._tag).toBe('NotReadyToGoLive');
  });
});

describe('go-live command', () => {
  const appDir = fileURLToPath(new URL('../../../../examples/my-app', import.meta.url));
  let logs: Array<string> = [];

  beforeEach(() => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.stubEnv('RELEASE_VERSION', '1.29.0');
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => {
      logs.push(args.join(' '));
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const goLive = (handler: (req: HttpRequest) => HttpResponse, dryRun: boolean) =>
    run(
      goLiveProgram({
        appDir,
        dryRun,
        yes: true,
        waitMinutes: 0,
        platform: Option.none(),
      }),
      handler,
    );

  it('--dry-run reports both stores and the plan, and releases nothing', async () => {
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'PENDING_DEVELOPER_RELEASE' }],
      playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED', 7, '7 (1.29.0)')]],
    });
    await goLive(handler, true);
    const out = logs.join('\n');
    expect(out).toContain('passed review, waiting to be released (PENDING_DEVELOPER_RELEASE)');
    expect(out).toContain('production release 7 (1.29.0)');
    expect(out).toContain('release App Store version 1.29.0');
    expect(out).toContain('Publish changes');
    expect(out).toContain('--dry-run — nothing released.');
    expect(writes(calls)).toEqual([]);
  });

  it('releases the App Store and names the Play step', async () => {
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'PENDING_DEVELOPER_RELEASE' }],
      playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED', 7, '7 (1.29.0)')]],
    });
    await goLive(handler, false);
    expect(writes(calls).map((c) => c.url)).toEqual([
      'https://api.appstoreconnect.apple.com/v1/appStoreVersionReleaseRequests',
    ]);
    expect(logs.join('\n')).toContain('Now in Google Play');
  });

  it('refuses, releasing nothing, while one store is in review', async () => {
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'IN_REVIEW' }],
      playByPoll: [[playRelease('APPROVED_NOT_PUBLISHED', 7, '7 (1.29.0)')]],
    });
    const error = await run(
      Effect.flip(
        goLiveProgram({
          appDir,
          dryRun: false,
          yes: true,
          waitMinutes: 0,
          platform: Option.none(),
        }),
      ),
      handler,
    );
    expect((error as { _tag: string })._tag).toBe('NotReadyToGoLive');
    expect(writes(calls)).toEqual([]);
  });
});
