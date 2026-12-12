import { generateKeyPairSync } from 'node:crypto';
import { ConfigProvider, Effect, Layer } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { AppleAuthLive } from '../../src/auth/AppleAuth';
import { GoogleAuthLive } from '../../src/auth/GoogleAuth';
import { type AscClient, AscClientLive } from '../../src/clients/AscClient';
import { type PlayClient, PlayClientLive } from '../../src/clients/PlayClient';
import { HttpClientTest, type HttpRequest, type HttpResponse } from '../../src/http/HttpClient';
import {
  planAppleSubmitReview,
  planPlaySubmitReview,
  submitAppleForReview,
  submitPlayForReview,
} from '../../src/ops/submit-review';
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

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly body?: string;
}

type Version = { id: string; versionString: string; state: string; releaseType?: string };
type Submission = { id: string; state: string; versionIds: ReadonlyArray<string> };
type TrackRelease = {
  name?: string;
  status?: string;
  versionCodes?: ReadonlyArray<string>;
  releaseNotes?: ReadonlyArray<{ language: string; text: string }>;
};

const NOTES = "What's new in 1.29.0: faster sync.";

/** App Store Connect and Play as submit-review reads and writes them; records every request. */
const makeBackend = (opts: {
  readonly versions?: ReadonlyArray<Version>;
  /** The build attached to ver-1; absent means none. */
  readonly build?: { processingState: string; usesNonExemptEncryption?: boolean | null };
  /** What's New per locale on ver-1. */
  readonly whatsNew?: Record<string, string | null>;
  readonly submissions?: ReadonlyArray<Submission>;
  /** Play's tracks as an edit reads them. */
  readonly tracks?: ReadonlyArray<{ track: string; releases: ReadonlyArray<TrackRelease> }>;
  /** Play's production releases with their lifecycle states. */
  readonly lifecycles?: ReadonlyArray<Record<string, unknown>>;
}) => {
  const calls: Array<Recorded> = [];
  const handler = (req: HttpRequest): HttpResponse => {
    const { method, url } = req;
    const body = typeof req.body === 'string' ? req.body : undefined;
    calls.push({ method, url, ...(body ? { body } : {}) });
    if (url.includes('oauth2.googleapis.com/token')) {
      return json(200, { access_token: 'ya29.fake', expires_in: 3600, token_type: 'Bearer' });
    }
    // App Store Connect
    if (method === 'GET' && url.includes('/v1/apps/app-1/appStoreVersions?')) {
      return json(200, {
        data: (opts.versions ?? []).map((v) => ({
          id: v.id,
          attributes: {
            versionString: v.versionString,
            appVersionState: v.state,
            releaseType: v.releaseType ?? 'AFTER_APPROVAL',
            platform: 'IOS',
          },
        })),
      });
    }
    if (method === 'GET' && url.endsWith('/v1/appStoreVersions/ver-1/relationships/build')) {
      return json(200, { data: opts.build ? { type: 'builds', id: 'build-1' } : null });
    }
    if (method === 'GET' && url.includes('/v1/builds/build-1?')) {
      return json(200, {
        data: {
          id: 'build-1',
          attributes: {
            version: '87',
            processingState: opts.build?.processingState,
            usesNonExemptEncryption: opts.build?.usesNonExemptEncryption ?? null,
          },
        },
      });
    }
    if (
      method === 'GET' &&
      url.endsWith('/v1/appStoreVersions/ver-1/appStoreVersionLocalizations')
    ) {
      return json(200, {
        data: Object.entries(opts.whatsNew ?? { 'en-US': NOTES }).map(([locale, whatsNew]) => ({
          id: `loc-${locale}`,
          attributes: { locale, whatsNew },
        })),
      });
    }
    if (method === 'GET' && url.includes('/v1/apps/app-1/reviewSubmissions?')) {
      return json(200, {
        data: (opts.submissions ?? []).map((s) => ({
          id: s.id,
          attributes: { state: s.state, platform: 'IOS' },
        })),
      });
    }
    const items = /\/v1\/reviewSubmissions\/([^/]+)\/items\?/.exec(url);
    if (method === 'GET' && items) {
      const s = opts.submissions?.find((x) => x.id === items[1]);
      return json(200, {
        data: (s?.versionIds ?? []).map((id, n) => ({
          id: `item-${n}`,
          relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id } } },
        })),
      });
    }
    if (method === 'PATCH' && url.endsWith('/v1/appStoreVersions/ver-1')) return json(200, {});
    if (method === 'POST' && url.endsWith('/v1/reviewSubmissions')) {
      return json(201, {
        data: { id: 'sub-new', attributes: { state: 'READY_FOR_REVIEW', platform: 'IOS' } },
      });
    }
    if (method === 'POST' && url.endsWith('/v1/reviewSubmissionItems')) {
      return json(201, { data: { id: 'item-new' } });
    }
    if (method === 'PATCH' && /\/v1\/reviewSubmissions\/[^/]+$/.test(url)) return json(200, {});
    // Google Play
    if (method === 'GET' && url.endsWith('/tracks/production/releases')) {
      return json(200, { releases: opts.lifecycles ?? [] });
    }
    if (method === 'POST' && url.endsWith('/edits')) return json(200, { id: 'edit-1' });
    if (method === 'GET' && url.endsWith('/edits/edit-1/tracks')) {
      return json(200, { tracks: opts.tracks ?? [] });
    }
    if (method === 'DELETE' && url.endsWith('/edits/edit-1')) return json(204, {});
    if (method === 'PUT' && url.endsWith('/edits/edit-1/tracks/production')) {
      return json(200, JSON.parse(body ?? '{}'));
    }
    if (method === 'POST' && url.endsWith('/edits/edit-1:commit'))
      return json(200, { id: 'edit-1' });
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

/** The failure's tag and problems, or 'ok'. */
const outcome = <A, E extends { _tag: string; problems?: ReadonlyArray<string> }>(
  program: Effect.Effect<A, E, AscClient | PlayClient>,
  handler: (req: HttpRequest) => HttpResponse,
) =>
  run(
    program.pipe(
      Effect.map(() => ({ tag: 'ok', problems: [] as ReadonlyArray<string> })),
      Effect.catch((e) => Effect.succeed({ tag: e._tag, problems: e.problems ?? [] })),
    ),
    handler,
  );

/** Every request that could change a store: anything but a GET, an edit opened or abandoned, or Google's token exchange. */
const writes = (calls: ReadonlyArray<Recorded>) =>
  calls.filter(
    (c) =>
      c.method !== 'GET' &&
      !c.url.includes('oauth2.googleapis.com') &&
      !(c.method === 'POST' && c.url.endsWith('/edits')) &&
      c.method !== 'DELETE',
  );

const ios: AppleStoreConfig = {
  bundleId: 'com.example.app',
  appId: 'app-1',
  locales: { 'en-US': { name: 'Example App', description: 'x', whatsNew: NOTES } },
};
const android: PlayStoreConfig = {
  packageName: 'com.example.app',
  locales: {
    'en-US': { title: 'Example App', shortDescription: 'x', fullDescription: 'x', whatsNew: NOTES },
  },
};

const update: ReadonlyArray<Version> = [
  { id: 'ver-1', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' },
  { id: 'ver-0', versionString: '1.28.0', state: 'READY_FOR_DISTRIBUTION' },
];
const readyBuild = { processingState: 'VALID', usesNonExemptEncryption: false };
const appleInput = { appDir: 'apps/example', ios, versionString: '1.29.0' };

describe('submit-review on the App Store', () => {
  it('sets a manual release, makes a review submission, adds the version and submits it', async () => {
    const { calls, handler } = makeBackend({ versions: update, build: readyBuild });
    const plan = await run(planAppleSubmitReview(appleInput), handler);
    expect(plan.problems).toEqual([]);
    expect(plan.alreadySubmitted).toBe(false);
    expect(writes(calls)).toEqual([]);

    const result = await run(submitAppleForReview(plan), handler);
    expect(result).toEqual({
      reviewSubmissionId: 'sub-new',
      createdSubmission: true,
      setManualRelease: true,
    });
    expect(
      writes(calls).map((c) => [
        c.method,
        c.url.replace(/^https:\/\/[^/]+/, ''),
        JSON.parse(c.body ?? 'null'),
      ]),
    ).toEqual([
      [
        'PATCH',
        '/v1/appStoreVersions/ver-1',
        { data: { type: 'appStoreVersions', id: 'ver-1', attributes: { releaseType: 'MANUAL' } } },
      ],
      [
        'POST',
        '/v1/reviewSubmissions',
        {
          data: {
            type: 'reviewSubmissions',
            attributes: { platform: 'IOS' },
            relationships: { app: { data: { type: 'apps', id: 'app-1' } } },
          },
        },
      ],
      [
        'POST',
        '/v1/reviewSubmissionItems',
        {
          data: {
            type: 'reviewSubmissionItems',
            relationships: {
              reviewSubmission: { data: { type: 'reviewSubmissions', id: 'sub-new' } },
              appStoreVersion: { data: { type: 'appStoreVersions', id: 'ver-1' } },
            },
          },
        },
      ],
      [
        'PATCH',
        '/v1/reviewSubmissions/sub-new',
        { data: { type: 'reviewSubmissions', id: 'sub-new', attributes: { submitted: true } } },
      ],
    ]);
  });

  it('resubmits the open submission after a rejection, without a new one or a new item', async () => {
    const { calls, handler } = makeBackend({
      versions: [
        { id: 'ver-1', versionString: '1.29.0', state: 'REJECTED', releaseType: 'MANUAL' },
        { id: 'ver-0', versionString: '1.28.0', state: 'READY_FOR_DISTRIBUTION' },
      ],
      build: readyBuild,
      submissions: [{ id: 'sub-7', state: 'UNRESOLVED_ISSUES', versionIds: ['ver-1'] }],
    });
    const plan = await run(planAppleSubmitReview(appleInput), handler);
    await run(submitAppleForReview(plan), handler);
    expect(
      writes(calls).map((c) => `${c.method} ${c.url.replace(/^https:\/\/[^/]+/, '')}`),
    ).toEqual(['PATCH /v1/reviewSubmissions/sub-7']);
  });

  it('sends nothing for a version already waiting for review', async () => {
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'WAITING_FOR_REVIEW' }],
    });
    const plan = await run(planAppleSubmitReview(appleInput), handler);
    expect(plan.alreadySubmitted).toBe(true);
    expect(await run(submitAppleForReview(plan), handler)).toBeUndefined();
    expect(writes(calls)).toEqual([]);
  });

  it('refuses, sending nothing, without a processed build, export compliance or matching What’s New', async () => {
    const { calls, handler } = makeBackend({
      versions: update,
      build: { processingState: 'PROCESSING', usesNonExemptEncryption: null },
      whatsNew: { 'en-US': 'Old notes', 'fr-FR': null },
    });
    const result = await outcome(
      planAppleSubmitReview(appleInput).pipe(Effect.flatMap(submitAppleForReview)),
      handler,
    );
    expect(result.tag).toBe('NotReadyForReview');
    expect(result.problems).toHaveLength(4);
    expect(result.problems.join('\n')).toMatch(/PROCESSING, not VALID/);
    expect(result.problems.join('\n')).toMatch(/export compliance/);
    expect(result.problems.join('\n')).toMatch(/en-US .* differs/);
    expect(result.problems.join('\n')).toMatch(/no What's New for fr-FR/);
    expect(writes(calls)).toEqual([]);
  });

  it('refuses without a build or a version', async () => {
    const noBuild = makeBackend({ versions: update });
    expect(
      (
        await outcome(
          planAppleSubmitReview(appleInput).pipe(Effect.flatMap(submitAppleForReview)),
          noBuild.handler,
        )
      ).problems,
    ).toEqual(['no build attached to 1.29.0: run `space-elevator ship`']);
    const noVersion = makeBackend({ versions: [] });
    const result = await outcome(
      planAppleSubmitReview(appleInput).pipe(Effect.flatMap(submitAppleForReview)),
      noVersion.handler,
    );
    expect(result.problems[0]).toMatch(/has no version 1.29.0/);
    expect(writes([...noBuild.calls, ...noVersion.calls])).toEqual([]);
  });

  it("doesn't ask for What's New on an app's first version", async () => {
    const { handler } = makeBackend({
      versions: [{ id: 'ver-1', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' }],
      build: readyBuild,
      whatsNew: { 'en-US': null },
    });
    expect((await run(planAppleSubmitReview(appleInput), handler)).problems).toEqual([]);
  });

  it('refuses while another submission is in review', async () => {
    const { handler } = makeBackend({
      versions: update,
      build: readyBuild,
      submissions: [{ id: 'sub-9', state: 'IN_REVIEW', versionIds: [] }],
    });
    const plan = await run(planAppleSubmitReview(appleInput), handler);
    expect(plan.problems).toEqual([
      'another review submission is IN_REVIEW (sub-9): wait for it, or cancel it in App Store Connect',
    ]);
  });
});

const internal = {
  track: 'internal',
  releases: [{ name: '87 (1.29.0)', status: 'completed', versionCodes: ['87'] }],
};
const playInput = { appDir: 'apps/example', android, versionString: '1.29.0' };

describe('submit-review on Google Play', () => {
  it('puts the uploaded versionCode on production with the What’s New and commits', async () => {
    const { calls, handler } = makeBackend({ tracks: [internal] });
    const plan = await run(planPlaySubmitReview({ ...playInput, versionCode: '87' }), handler);
    expect(plan.problems).toEqual([]);
    expect(plan.fromTrack).toBe('internal');
    expect(writes(calls)).toEqual([]);

    expect(await run(submitPlayForReview(plan), handler)).toBe(true);
    const sent = writes(calls);
    expect(sent.map((c) => `${c.method} ${c.url.split('/applications/')[1]}`)).toEqual([
      'PUT com.example.app/edits/edit-1/tracks/production',
      'POST com.example.app/edits/edit-1:commit',
    ]);
    expect(JSON.parse(sent[0]?.body ?? '{}')).toEqual({
      track: 'production',
      releases: [
        {
          name: '87 (1.29.0)',
          status: 'completed',
          versionCodes: ['87'],
          releaseNotes: [{ language: 'en-US', text: NOTES }],
        },
      ],
    });
  });

  it('makes a staged rollout with --rollout', async () => {
    const { handler } = makeBackend({ tracks: [internal] });
    const plan = await run(
      planPlaySubmitReview({ ...playInput, versionCode: '87', rollout: 0.2 }),
      handler,
    );
    expect(plan.release).toMatchObject({ status: 'inProgress', userFraction: 0.2 });
  });

  it('finds the versionCode by the version in the release name when app.json has none', async () => {
    const { handler } = makeBackend({ tracks: [internal] });
    const plan = await run(planPlaySubmitReview(playInput), handler);
    expect(plan.versionCode).toBe('87');
  });

  it('sends nothing when the versionCode is already in review on production', async () => {
    const { calls, handler } = makeBackend({
      tracks: [internal],
      lifecycles: [
        {
          releaseName: '87 (1.29.0)',
          releaseLifecycleState: 'RELEASE_LIFECYCLE_STATE_IN_REVIEW',
          activeArtifacts: [{ versionCode: 87 }],
        },
      ],
    });
    const plan = await run(planPlaySubmitReview({ ...playInput, versionCode: '87' }), handler);
    expect(plan.alreadySubmitted).toBe(true);
    expect(await run(submitPlayForReview(plan), handler)).toBe(false);
    expect(writes(calls)).toEqual([]);
  });

  it('refuses, sending nothing, when the build isn’t uploaded or there’s no What’s New', async () => {
    const { calls, handler } = makeBackend({ tracks: [] });
    const result = await outcome(
      planPlaySubmitReview({
        ...playInput,
        android: {
          ...android,
          locales: { 'en-US': { ...android.locales['en-US']!, whatsNew: undefined } },
        },
        versionCode: '88',
      }).pipe(Effect.flatMap(submitPlayForReview)),
      handler,
    );
    expect(result.tag).toBe('NotReadyForReview');
    expect(result.problems).toEqual([
      "versionCode 88 isn't on any Play track: upload the build (eas submit) first",
      "no What's New in apps/example/stores/android/metadata.json",
    ]);
    expect(writes(calls)).toEqual([]);
  });
});
