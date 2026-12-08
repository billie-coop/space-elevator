import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigProvider, Duration, Effect, Fiber, Layer, Schedule } from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect, it } from 'vite-plus/test';
import { AppleAuthLive } from '../../src/auth/AppleAuth';
import { GoogleAuthLive } from '../../src/auth/GoogleAuth';
import { type AscClient, AscClientLive } from '../../src/clients/AscClient';
import { type PlayClient, PlayClientLive } from '../../src/clients/PlayClient';
import { HttpClientTest, type HttpRequest, type HttpResponse } from '../../src/http/HttpClient';
import type { AppleStoreConfig, PlayStoreConfig } from '../../src/schema/store-config';
import { planAppleForVersion } from '../../src/ops/push';
import {
  diffAppleSet,
  planAppleScreenshots,
  type ResolvedSource,
  uploadAppleScreenshots,
  uploadPlayImages,
} from '../../src/ops/screenshots-upload';
import {
  type BuildPoll,
  checkWhatsNewVersions,
  planShip,
  runShip,
  type ShipEvent,
  waitForValidBuild,
} from '../../src/ops/ship';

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

const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly body?: string | Uint8Array;
}

interface Version {
  readonly id: string;
  readonly versionString: string;
  readonly state: string;
}
interface Localization {
  readonly id: string;
  readonly attributes: Record<string, string>;
}
interface LiveShot {
  readonly checksum: string;
  readonly state?: string;
}
interface Build {
  readonly id: string;
  readonly version: string;
  readonly processingState: string;
}

/**
 * A stateful ASC + Play backend. Creating an App Store version copies the seed
 * version's localizations minus what's-new, the way Apple does. `buildsByPoll`
 * gives the builds for the nth builds read (the last entry repeats).
 */
const makeBackend = (opts: {
  readonly versions?: ReadonlyArray<Version>;
  readonly versionLocalizations?: Record<string, ReadonlyArray<Localization>>;
  readonly buildsByPoll?: ReadonlyArray<ReadonlyArray<Build>>;
  /** localization id → display type → live screenshots in order. */
  readonly appleSets?: Record<string, Record<string, ReadonlyArray<LiveShot>>>;
  readonly playListings?: ReadonlyArray<Record<string, string>>;
  /** `${language}/${imageType}` → live sha256s in order. */
  readonly playImages?: Record<string, ReadonlyArray<string>>;
  readonly trackReleases?: ReadonlyArray<Record<string, unknown>>;
  /** Build already attached to each version, by version id. */
  readonly attachedBuilds?: Record<string, string>;
  /** Answers a request before the fake backend does, when it returns a response. */
  readonly override?: (req: HttpRequest) => HttpResponse | undefined;
}) => {
  const calls: Array<Recorded> = [];
  const versions = [...(opts.versions ?? [])];
  const versionLocs: Record<string, ReadonlyArray<Localization>> = {
    ...opts.versionLocalizations,
  };
  let buildPolls = 0;
  let uploads = 0;

  /** One localization's sets with their screenshots, the way `include=appScreenshots` returns them. */
  const setsFor = (locId: string) => {
    const sets = Object.entries(opts.appleSets?.[locId] ?? {});
    const shotId = (type: string, i: number) => `shot:${locId}:${type}:${i}`;
    return {
      data: sets.map(([type, shots]) => ({
        id: `set:${locId}:${type}`,
        attributes: { screenshotDisplayType: type },
        relationships: {
          appScreenshots: {
            data: shots.map((_, i) => ({ type: 'appScreenshots', id: shotId(type, i) })),
          },
        },
      })),
      included: sets.flatMap(([type, shots]) =>
        shots.map((shot, i) => ({
          type: 'appScreenshots',
          id: shotId(type, i),
          attributes: {
            sourceFileChecksum: shot.checksum,
            assetDeliveryState: { state: shot.state ?? 'COMPLETE' },
          },
        })),
      ),
    };
  };

  const handler = (req: HttpRequest): HttpResponse => {
    const { method, url, body } = req;
    calls.push({ method, url, body });
    const overridden = opts.override?.(req);
    if (overridden) return overridden;

    if (url.includes('oauth2.googleapis.com/token')) {
      return json(200, { access_token: 'ya29.fake', expires_in: 3600, token_type: 'Bearer' });
    }

    // --- App Store Connect ---
    if (method === 'GET' && url.includes('/appStoreVersions?')) {
      return json(200, {
        data: versions.map((v) => ({
          id: v.id,
          attributes: { versionString: v.versionString, appStoreState: v.state, platform: 'IOS' },
        })),
      });
    }
    if (method === 'POST' && url.endsWith('/v1/appStoreVersions')) {
      const versionString = (
        JSON.parse(String(body)) as {
          data: { attributes: { versionString: string } };
        }
      ).data.attributes.versionString;
      const seed = versions.find((v) => v.state === 'READY_FOR_SALE');
      versionLocs['ver-new'] = (seed ? (versionLocs[seed.id] ?? []) : []).map((l) => {
        const { whatsNew: _dropped, ...rest } = l.attributes;
        return { id: `${l.id}-new`, attributes: rest };
      });
      versions.push({ id: 'ver-new', versionString, state: 'PREPARE_FOR_SUBMISSION' });
      return json(201, {
        data: {
          id: 'ver-new',
          attributes: { versionString, appStoreState: 'PREPARE_FOR_SUBMISSION' },
        },
      });
    }
    const vlocs = /\/v1\/appStoreVersions\/([^/]+)\/appStoreVersionLocalizations$/.exec(url);
    if (method === 'GET' && vlocs) {
      return json(200, { data: versionLocs[vlocs[1] ?? ''] ?? [] });
    }
    if (method === 'GET' && url.endsWith('/appInfos')) {
      return json(200, {
        data: [{ id: 'info-1', attributes: { appStoreState: 'READY_FOR_SALE' } }],
      });
    }
    if (method === 'GET' && url.endsWith('/appInfoLocalizations')) {
      return json(200, {
        data: [{ id: 'iloc-en', attributes: { locale: 'en-US', name: 'Example App' } }],
      });
    }
    if (method === 'GET' && url.includes('/preReleaseVersions?')) {
      return json(200, { data: [{ id: 'pre-1' }] });
    }
    if (method === 'GET' && url.includes('/preReleaseVersions/pre-1/builds')) {
      const polls = opts.buildsByPoll ?? [[]];
      const builds = polls[Math.min(buildPolls, polls.length - 1)] ?? [];
      buildPolls++;
      return json(200, {
        data: builds.map((b) => ({
          id: b.id,
          attributes: { version: b.version, processingState: b.processingState },
        })),
      });
    }
    if (method === 'GET' && /\/v1\/appInfos\/[^/?]+\?include=/.test(url)) {
      return json(200, { data: { id: 'info-1', relationships: {} } });
    }
    const linkage = /\/v1\/appStoreVersions\/([^/]+)\/relationships\/build$/.exec(url);
    if (method === 'GET' && linkage) {
      const id = opts.attachedBuilds?.[linkage[1] ?? ''];
      return json(200, { data: id ? { type: 'builds', id } : null });
    }
    const patchedVersion = /\/v1\/appStoreVersions\/([^/?]+)$/.exec(url);
    if (method === 'PATCH' && patchedVersion) {
      const renamed = (
        JSON.parse(String(body)) as { data: { attributes?: { versionString?: string } } }
      ).data.attributes?.versionString;
      const i = versions.findIndex((v) => v.id === patchedVersion[1]);
      const current = versions[i];
      if (renamed && current) versions[i] = { ...current, versionString: renamed };
      return json(200, { data: { id: 'ver', attributes: {} } });
    }
    if (method === 'PATCH' && url.includes('/appStoreVersionLocalizations/')) {
      return json(200, { data: { id: 'patched', attributes: {} } });
    }
    if (method === 'POST' && url.endsWith('/v1/appStoreVersionLocalizations')) {
      return json(201, { data: { id: 'vloc-created' } });
    }
    if (method === 'PATCH' && url.includes('/appInfoLocalizations/')) {
      return json(200, { data: { id: 'patched', attributes: {} } });
    }
    const setsOf = /\/v1\/appStoreVersionLocalizations\/([^/]+)\/appScreenshotSets\?/.exec(url);
    if (method === 'GET' && setsOf) return json(200, setsFor(setsOf[1] ?? ''));
    if (method === 'POST' && url.endsWith('/v1/appScreenshotSets')) {
      return json(201, { data: { id: 'set-created' } });
    }
    if (method === 'POST' && url.endsWith('/v1/appScreenshots')) {
      uploads++;
      return json(201, {
        data: {
          id: `uploaded-${uploads}`,
          attributes: {
            uploadOperations: [
              { method: 'PUT', url: 'https://upload.example/part', offset: 0, length: 1e6 },
            ],
          },
        },
      });
    }
    if (url.startsWith('https://upload.example/')) return { status: 200, body: '' };
    if (method === 'PATCH' && url.includes('/appScreenshots')) return { status: 204, body: '' };

    // --- Google Play ---
    if (method === 'POST' && url.endsWith('/edits')) return json(200, { id: 'edit-1' });
    if (method === 'GET' && url.endsWith('/listings')) {
      return json(200, { listings: opts.playListings ?? [] });
    }
    if (method === 'GET' && url.endsWith('/details')) return json(200, {});
    const images = /\/edits\/edit-1\/listings\/([^/]+)\/([^/?]+)$/.exec(url);
    if (method === 'GET' && images) {
      const hashes = opts.playImages?.[`${images[1]}/${images[2]}`] ?? [];
      return json(200, { images: hashes.map((h, i) => ({ id: `img-${i}`, sha256: h })) });
    }
    if (method === 'PUT' && url.includes('/listings/')) return json(200, {});
    if (method === 'POST' && url.includes('/upload/androidpublisher/')) return json(200, {});
    if (method === 'GET' && url.includes('/tracks/')) {
      return json(200, { track: 'internal', releases: opts.trackReleases ?? [] });
    }
    if (method === 'PUT' && url.includes('/tracks/')) return json(200, { track: 'internal' });
    if (method === 'POST' && url.includes(':commit')) return json(200, { id: 'edit-1' });
    if (method === 'DELETE') return { status: 204, body: '' };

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

const ios = (whatsNew?: string): AppleStoreConfig => ({
  bundleId: 'com.example.app',
  appId: 'app-1',
  locales: {
    'en-US': {
      name: 'Example App',
      description: 'Live description',
      ...(whatsNew ? { whatsNew } : {}),
    },
  },
});

const android = (whatsNew?: string): PlayStoreConfig => ({
  packageName: 'com.example.app',
  locales: {
    'en-US': {
      title: 'Example App',
      shortDescription: 'New short',
      fullDescription: 'Full',
      ...(whatsNew ? { whatsNew } : {}),
    },
  },
});

const LIVE_VERSION: Version = { id: 'ver-live', versionString: '1.28.0', state: 'READY_FOR_SALE' };
const LIVE_LOCS = {
  'ver-live': [
    {
      id: 'vloc-live',
      attributes: {
        locale: 'en-US',
        description: 'Live description',
        whatsNew: 'Bug fixes',
      },
    },
  ],
};

// A unique app dir with no stores/ screenshots, so plans resolve no sources.
const emptyAppDir = mkdtempSync(join(tmpdir(), 'ship-app-'));

// ---------------------------------------------------------------------------
// What's-new guard
// ---------------------------------------------------------------------------

describe('checkWhatsNewVersions', () => {
  it('refuses a note naming another version, citing file, locale and version', async () => {
    const error = await Effect.runPromise(
      checkWhatsNewVersions({
        appDir: 'apps/example',
        versionString: '1.16.0',
        ios: ios("What's New in 1.15.0\n\n- Fixes"),
        android: android("What's New in 1.16.0"),
      }).pipe(Effect.flip),
    );
    expect(error._tag).toBe('WhatsNewVersionMismatch');
    expect(error.mismatches).toEqual([
      { file: 'apps/example/stores/ios/metadata.json', locale: 'en-US', found: '1.15.0' },
    ]);
    expect(error.message).toContain('1.15.0');
  });

  it('passes a generic note and a note naming the app version', async () => {
    await Effect.runPromise(
      checkWhatsNewVersions({
        appDir: '.',
        versionString: '1.33.0',
        ios: ios("We're always working to make Example App faster."),
        android: android("What's New in 1.33.0"),
      }),
    );
  });

  it('does not read a four-part number as a version', async () => {
    await Effect.runPromise(
      checkWhatsNewVersions({
        appDir: '.',
        versionString: '1.33.0',
        ios: ios('Supports firmware 2.1.0.7'),
        android: undefined,
      }),
    );
  });

  it('stops planShip before any store request', async () => {
    const { calls, handler } = makeBackend({});
    const error = await run(
      planShip({
        appDir: emptyAppDir,
        versionString: '1.29.0',
        ios: ios('New in 1.28.0'),
        android: android(),
        playListing: true,
        screenshots: true,
      }).pipe(Effect.flip),
      handler,
    );
    expect((error as { _tag?: string })._tag).toBe('WhatsNewVersionMismatch');
    expect(calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Target version
// ---------------------------------------------------------------------------

describe('target version selection', () => {
  it('planAppleForVersion diffs against the named version, not the first editable one', async () => {
    const { calls, handler } = makeBackend({
      versions: [
        { id: 'ver-a', versionString: '1.1.0', state: 'PREPARE_FOR_SUBMISSION' },
        { id: 'ver-b', versionString: '1.2.0', state: 'PREPARE_FOR_SUBMISSION' },
      ],
      versionLocalizations: {
        'ver-b': [{ id: 'vloc-b', attributes: { locale: 'en-US', description: 'old' } }],
      },
    });
    const plan = await run(
      planAppleForVersion({
        ios: ios(),
        appId: 'app-1',
        versionId: 'ver-b',
        versionString: '1.2.0',
      }),
      handler,
    );
    expect(plan.versionId).toBe('ver-b');
    expect(plan.targets[0]?.versionLocalizationId).toBe('vloc-b');
    expect(calls.some((c) => c.url.includes('/ver-a/'))).toBe(false);
  });

  it('creates the version, then pushes listing and what-s-new into it', async () => {
    const { calls, handler } = makeBackend({
      versions: [LIVE_VERSION],
      versionLocalizations: LIVE_LOCS,
      buildsByPoll: [[{ id: 'build-7', version: '7', processingState: 'VALID' }]],
      trackReleases: [{ status: 'draft', versionCodes: ['7'] }],
    });
    const input = {
      appDir: emptyAppDir,
      versionString: '1.29.0',
      ios: ios('Fresh notes'),
      android: android('Fresh notes'),
      playListing: true,
      screenshots: true,
    };
    const plan = await run(planShip(input), handler);

    expect(plan.apple?.version).toBeUndefined();
    expect(plan.apple?.push).toBeUndefined();
    // Apple does not copy what's-new into a new version, so the preview shows it
    // as new even though the live version's note happens to differ anyway.
    expect(plan.apple?.listing.changes.map((c) => c.path)).toEqual(['ios.en-US.whatsNew']);
    expect(plan.apple?.listing.changes[0]?.from).toBeUndefined();
    expect(plan.apple?.listing.newLocales).toEqual([]);
    // Planning wrote nothing.
    const writes = calls.filter(
      (c) =>
        c.method === 'PATCH' ||
        c.method === 'PUT' ||
        (c.method === 'POST' && !c.url.endsWith('/edits') && !c.url.includes('oauth2')),
    );
    expect(writes).toEqual([]);

    const events: Array<ShipEvent> = [];
    await run(
      runShip({
        plan,
        ios: input.ios,
        android: input.android,
        buildTimeout: Duration.minutes(1),
        buildPollInterval: Duration.seconds(30),
        report: (e) => Effect.sync(() => events.push(e)),
      }),
      handler,
    );

    expect(events.map((e) => e._tag)).toEqual([
      'AppleVersion',
      'AppleListing',
      'BuildAttached',
      'PlayListing',
      'PlayReleaseNotes',
    ]);
    expect(
      calls.filter((c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreVersions')),
    ).toHaveLength(1);
    // The listing went to the created version's copied localization.
    const whatsNew = calls.find(
      (c) => c.method === 'PATCH' && c.url.endsWith('/appStoreVersionLocalizations/vloc-live-new'),
    );
    expect(whatsNew?.body).toContain('Fresh notes');
    const attach = calls.find(
      (c) => c.method === 'PATCH' && c.url.endsWith('/appStoreVersions/ver-new'),
    );
    expect(attach?.body).toContain('build-7');
  });

  it('reuses the editable version and applies the exact plan it showed', async () => {
    const { calls, handler } = makeBackend({
      versions: [
        LIVE_VERSION,
        { id: 'ver-next', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' },
      ],
      versionLocalizations: {
        ...LIVE_LOCS,
        'ver-next': [
          { id: 'vloc-next', attributes: { locale: 'en-US', description: 'Live description' } },
        ],
      },
      buildsByPoll: [[{ id: 'build-8', version: '8', processingState: 'VALID' }]],
      attachedBuilds: { 'ver-next': 'build-8' },
    });
    const input = {
      appDir: emptyAppDir,
      versionString: '1.29.0',
      ios: ios('Notes'),
      android: undefined,
      playListing: true,
      screenshots: true,
    };
    const plan = await run(planShip(input), handler);
    expect(plan.apple?.version).toEqual({ id: 'ver-next', state: 'PREPARE_FOR_SUBMISSION' });
    expect(plan.apple?.push?.versionId).toBe('ver-next');
    expect(plan.apple?.builds.map((b) => b.id)).toEqual(['build-8']);
    expect(plan.apple?.attachedBuildId).toBe('build-8');

    await run(
      runShip({
        plan,
        ios: input.ios,
        android: undefined,
        buildTimeout: Duration.minutes(1),
        buildPollInterval: Duration.seconds(30),
        report: () => Effect.void,
      }),
      handler,
    );
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreVersions'))).toBe(
      false,
    );
    expect(
      calls.some(
        (c) => c.method === 'PATCH' && c.url.endsWith('/appStoreVersionLocalizations/vloc-next'),
      ),
    ).toBe(true);
  });

  it("renames Apple's starter version, then pushes into it", async () => {
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-start', versionString: '1.0', state: 'PREPARE_FOR_SUBMISSION' }],
      versionLocalizations: {
        'ver-start': [{ id: 'vloc-start', attributes: { locale: 'en-US' } }],
      },
      buildsByPoll: [[{ id: 'build-1', version: '10000', processingState: 'VALID' }]],
    });
    const input = {
      appDir: emptyAppDir,
      versionString: '1.29.0',
      ios: ios('Notes'),
      android: undefined,
      playListing: true,
      screenshots: true,
    };
    const plan = await run(planShip(input), handler);
    expect(plan.apple?.version).toEqual({
      id: 'ver-start',
      state: 'PREPARE_FOR_SUBMISSION',
      renameFrom: '1.0',
    });
    expect(plan.apple?.push?.versionId).toBe('ver-start');
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);

    const events: Array<ShipEvent> = [];
    await run(
      runShip({
        plan,
        ios: input.ios,
        android: undefined,
        buildTimeout: Duration.minutes(1),
        buildPollInterval: Duration.seconds(30),
        report: (e) => Effect.sync(() => events.push(e)),
      }),
      handler,
    );
    expect(events[0]).toEqual({
      _tag: 'AppleVersion',
      versionString: '1.29.0',
      created: false,
      renamedFrom: '1.0',
    });
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreVersions'))).toBe(
      false,
    );
    expect(
      calls.some(
        (c) => c.method === 'PATCH' && c.url.endsWith('/appStoreVersionLocalizations/vloc-start'),
      ),
    ).toBe(true);
  });

  it('refuses when a different version is still in flight', async () => {
    const { handler } = makeBackend({
      versions: [LIVE_VERSION, { id: 'ver-old', versionString: '1.28.1', state: 'REJECTED' }],
    });
    const error = await run(
      planShip({
        appDir: emptyAppDir,
        versionString: '1.29.0',
        ios: ios(),
        android: undefined,
        playListing: true,
        screenshots: true,
      }).pipe(Effect.flip),
      handler,
    );
    expect((error as { message?: string }).message).toContain('1.28.1');
  });
});

// ---------------------------------------------------------------------------
// Build wait
// ---------------------------------------------------------------------------

describe('waitForValidBuild', () => {
  it('keeps polling through no-build and PROCESSING until a build is VALID', async () => {
    const { handler } = makeBackend({
      buildsByPoll: [
        [],
        [{ id: 'b9', version: '9', processingState: 'PROCESSING' }],
        [{ id: 'b9', version: '9', processingState: 'VALID' }],
      ],
    });
    const pending: Array<BuildPoll> = [];
    const build = await run(
      Effect.gen(function* () {
        const fiber = yield* waitForValidBuild({
          appId: 'app-1',
          versionString: '1.29.0',
          timeout: Duration.minutes(45),
          interval: Duration.seconds(30),
          onPending: (poll) => Effect.sync(() => pending.push(poll)),
        }).pipe(Effect.forkChild);
        for (let i = 0; i < 2; i++) {
          yield* settle;
          yield* TestClock.adjust('30 seconds');
        }
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
      handler,
    );

    expect(build.id).toBe('b9');
    expect(pending.map((p) => p.builds.map((b) => b.processingState))).toEqual([
      [],
      ['PROCESSING'],
    ]);
    expect(pending.map((p) => Duration.toSeconds(p.elapsed))).toEqual([0, 30]);
  });

  it('fails with BuildWaitTimeout when no build turns VALID in time', async () => {
    const { handler } = makeBackend({
      buildsByPoll: [[{ id: 'b9', version: '9', processingState: 'PROCESSING' }]],
    });
    const error = await run(
      Effect.gen(function* () {
        const fiber = yield* waitForValidBuild({
          appId: 'app-1',
          versionString: '1.29.0',
          timeout: Duration.minutes(1),
          interval: Duration.seconds(30),
          onPending: () => Effect.void,
        }).pipe(Effect.flip, Effect.forkChild);
        for (let i = 0; i < 3; i++) {
          yield* settle;
          yield* TestClock.adjust('30 seconds');
        }
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
      handler,
    );
    expect(error._tag).toBe('BuildWaitTimeout');
    expect(error.message).toContain('Re-running');
  });
});

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------

const shotsDir = mkdtempSync(join(tmpdir(), 'ship-shots-'));
writeFileSync(join(shotsDir, '01.png'), 'one');
writeFileSync(join(shotsDir, '02.png'), 'two');
const iphone: ResolvedSource = {
  locale: 'en-US',
  family: 'iphone-6.9',
  dir: shotsDir,
  files: [join(shotsDir, '01.png'), join(shotsDir, '02.png')],
};
const phone: ResolvedSource = { ...iphone, family: 'phone' };

const appleWithShots = (shots: ReadonlyArray<LiveShot>) =>
  makeBackend({
    versions: [{ id: 'ver-next', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' }],
    versionLocalizations: { 'ver-next': [{ id: 'vloc-next', attributes: { locale: 'en-US' } }] },
    appleSets: { 'vloc-next': { APP_IPHONE_67: shots } },
  });

describe('screenshot skip', () => {
  it('skips an Apple set whose live checksums match in order', async () => {
    const { calls, handler } = appleWithShots([{ checksum: md5('one') }, { checksum: md5('two') }]);
    const plans = await run(
      planAppleScreenshots({ versionId: 'ver-next', sources: [iphone] }),
      handler,
    );
    expect(plans.map((p) => p.status)).toEqual(['unchanged']);

    const progress: Array<boolean> = [];
    const result = await run(
      uploadAppleScreenshots({
        ios: ios(),
        sources: [iphone],
        onSet: (set) => Effect.sync(() => progress.push(set.skipped)),
      }),
      handler,
    );
    expect(progress).toEqual([true]);
    expect(result.sets[0]).toMatchObject({ skipped: true, uploaded: 0, removed: 0 });
    expect(calls.some((c) => c.method === 'DELETE' || c.url.endsWith('/v1/appScreenshots'))).toBe(
      false,
    );
  });

  const upload = (handler: (req: HttpRequest) => HttpResponse) =>
    run(
      uploadAppleScreenshots({
        ios: ios(),
        sources: [iphone],
        version: { id: 'ver-next', versionString: '1.29.0' },
        busyRetry: Schedule.recurs(3),
      }),
      handler,
    );
  const shot = (i: number) => `shot:vloc-next:APP_IPHONE_67:${i}`;
  const writes = (calls: ReadonlyArray<Recorded>) =>
    calls
      .filter((c) => c.method !== 'GET' && !c.url.startsWith('https://upload.example/'))
      .filter((c) => !(c.method === 'PATCH' && /\/v1\/appScreenshots\/uploaded-/.test(c.url)))
      .map((c) => {
        const path = c.url.replace('https://api.appstoreconnect.apple.com', '');
        const order = path.endsWith('/relationships/appScreenshots')
          ? ` ${(JSON.parse(String(c.body)) as { data: Array<{ id: string }> }).data.map((d) => d.id).join(',')}`
          : '';
        return `${c.method} ${path}${order}`;
      });

  it('only reorders a set whose images are all live in another order', async () => {
    const { calls, handler } = appleWithShots([{ checksum: md5('two') }, { checksum: md5('one') }]);
    const result = await upload(handler);
    expect(result.sets[0]).toMatchObject({ skipped: false, removed: 0, uploaded: 0 });
    expect(writes(calls)).toEqual([
      `PATCH /v1/appScreenshotSets/set:vloc-next:APP_IPHONE_67/relationships/appScreenshots ${shot(1)},${shot(0)}`,
    ]);
  });

  it('replaces just the changed or failed image, keeping the rest', async () => {
    for (const second of [
      { checksum: md5('changed') },
      { checksum: md5('two'), state: 'FAILED' },
    ]) {
      const { calls, handler } = appleWithShots([{ checksum: md5('one') }, second]);
      const result = await upload(handler);
      expect(result.sets[0]).toMatchObject({ removed: 1, uploaded: 1 });
      // The upload lands last, where it belongs, so no reorder.
      expect(writes(calls)).toEqual([
        `DELETE /v1/appScreenshots/${shot(1)}`,
        'POST /v1/appScreenshots',
      ]);
    }
  });

  it('reorders after replacing an image that is not last', async () => {
    const { calls, handler } = appleWithShots([
      { checksum: md5('changed') },
      { checksum: md5('two') },
    ]);
    await upload(handler);
    expect(writes(calls)).toEqual([
      `DELETE /v1/appScreenshots/${shot(0)}`,
      'POST /v1/appScreenshots',
      `PATCH /v1/appScreenshotSets/set:vloc-next:APP_IPHONE_67/relationships/appScreenshots uploaded-1,${shot(1)}`,
    ]);
  });

  it('deletes a reservation an interrupted run never committed', async () => {
    const { calls, handler } = appleWithShots([
      { checksum: md5('one') },
      { checksum: md5('two') },
      { checksum: md5('three'), state: 'AWAITING_UPLOAD' },
    ]);
    await upload(handler);
    expect(writes(calls)).toEqual([`DELETE /v1/appScreenshots/${shot(2)}`]);
  });

  it('reads each localization once for all its sets', async () => {
    const ipad: ResolvedSource = { ...iphone, family: 'ipad-13' };
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-next', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' }],
      versionLocalizations: { 'ver-next': [{ id: 'vloc-next', attributes: { locale: 'en-US' } }] },
      appleSets: {
        'vloc-next': {
          APP_IPHONE_67: [{ checksum: md5('one') }, { checksum: md5('two') }],
          APP_IPAD_PRO_3GEN_129: [{ checksum: md5('one') }],
        },
      },
    });
    const plans = await run(
      planAppleScreenshots({ versionId: 'ver-next', sources: [iphone, ipad] }),
      handler,
    );
    expect(plans.map((p) => [p.status, p.remove, p.add])).toEqual([
      ['unchanged', 0, 0],
      ['upload', 0, 1],
    ]);
    expect(calls.filter((c) => c.url.includes('/appScreenshotSets?'))).toHaveLength(1);
  });

  const busy = (match: (req: HttpRequest) => boolean, times: number) => {
    let refused = 0;
    return (req: HttpRequest): HttpResponse | undefined => {
      if (!match(req) || refused >= times) return undefined;
      refused++;
      return json(409, {
        errors: [{ status: '409', detail: "Can't Add/Remove Relationship when reorder Set" }],
      });
    };
  };

  it('waits out a set that is still busy reordering', async () => {
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-next', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' }],
      versionLocalizations: { 'ver-next': [{ id: 'vloc-next', attributes: { locale: 'en-US' } }] },
      appleSets: {
        'vloc-next': { APP_IPHONE_67: [{ checksum: md5('one') }, { checksum: md5('changed') }] },
      },
      override: busy((req) => req.method === 'DELETE', 2),
    });
    const result = await upload(handler);
    expect(result.sets[0]).toMatchObject({ removed: 1, uploaded: 1 });
    expect(result.sets[0]?.recreated).toBeUndefined();
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(3);
  });

  it('recreates a set that stays busy, uploading every image into the new one', async () => {
    const { calls, handler } = makeBackend({
      versions: [{ id: 'ver-next', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' }],
      versionLocalizations: { 'ver-next': [{ id: 'vloc-next', attributes: { locale: 'en-US' } }] },
      appleSets: {
        'vloc-next': { APP_IPHONE_67: [{ checksum: md5('one') }, { checksum: md5('changed') }] },
      },
      override: busy(
        (req) => req.method === 'DELETE' && req.url.includes('/v1/appScreenshots/'),
        99,
      ),
    });
    const result = await upload(handler);
    expect(result.sets[0]).toMatchObject({ removed: 2, uploaded: 2, recreated: true });
    expect(writes(calls).slice(-4)).toEqual([
      'DELETE /v1/appScreenshotSets/set:vloc-next:APP_IPHONE_67',
      'POST /v1/appScreenshotSets',
      'POST /v1/appScreenshots',
      'POST /v1/appScreenshots',
    ]);
    // The fresh set's own uploads land in order.
    expect(calls.some((c) => c.url.includes('set-created/relationships'))).toBe(false);
  });

  it('skips a Play image type whose live sha256s match in order, and uploads one that does not', async () => {
    const tablet: ResolvedSource = { ...iphone, family: 'tablet-7' };
    const { calls, handler } = makeBackend({
      playImages: {
        'en-US/phoneScreenshots': [sha256('one'), sha256('two')],
        'en-US/sevenInchScreenshots': [sha256('two'), sha256('one')],
      },
    });
    const progress: Array<string> = [];
    const result = await run(
      uploadPlayImages({
        android: android(),
        sources: [phone, tablet],
        onSet: (set) => Effect.sync(() => progress.push(`${set.imageType}:${set.skipped}`)),
      }),
      handler,
    );

    expect(progress).toEqual(['phoneScreenshots:true', 'sevenInchScreenshots:false']);
    expect(result.unchanged).toEqual([{ language: 'en-US', imageType: 'phoneScreenshots' }]);
    expect(result.uploaded.map((u) => u.imageType)).toEqual(['sevenInchScreenshots']);
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/phoneScreenshots'))).toBe(
      false,
    );
    expect(calls.filter((c) => c.url.includes('/upload/androidpublisher/'))).toHaveLength(2);
  });

  it('opens no write edit when every Play set already matches', async () => {
    const { calls, handler } = makeBackend({
      playImages: { 'en-US/phoneScreenshots': [sha256('one'), sha256('two')] },
    });
    const result = await run(uploadPlayImages({ android: android(), sources: [phone] }), handler);
    expect(result.committed).toBe(false);
    expect(calls.some((c) => c.url.includes(':commit'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Play listing opt-out
// ---------------------------------------------------------------------------

describe('Play release notes', () => {
  it('fails when Play has no release for the build versionCode', async () => {
    const { handler } = makeBackend({
      trackReleases: [{ status: 'completed', versionCodes: ['6'] }],
    });
    const input = {
      appDir: emptyAppDir,
      versionString: '1.29.0',
      ios: undefined,
      android: android('Notes'),
      playListing: false,
      screenshots: true,
    };
    const plan = await run(planShip(input), handler);
    const error = await run(
      Effect.flip(
        runShip({
          plan,
          ios: undefined,
          android: input.android,
          buildTimeout: Duration.minutes(1),
          buildPollInterval: Duration.seconds(30),
          playVersionCode: '7',
          report: () => Effect.void,
        }),
      ),
      handler,
    );
    expect(error._tag).toBe('StoreConfigError');
    expect(String((error as { message?: string }).message)).toContain('versionCode 7');
  });
});

describe('--no-play-listing', () => {
  it('reads and writes no listing, but still sets release notes', async () => {
    const { calls, handler } = makeBackend({
      playListings: [
        { language: 'en-US', title: 'Old', shortDescription: 'Old', fullDescription: 'Old' },
      ],
      trackReleases: [{ status: 'draft', versionCodes: ['7'] }],
    });
    const input = {
      appDir: emptyAppDir,
      versionString: '1.29.0',
      ios: undefined,
      android: android('Notes'),
      playListing: false,
      screenshots: true,
    };
    const plan = await run(planShip(input), handler);
    expect(plan.play?.push).toBeUndefined();
    expect(plan.play?.releaseNoteLanguages).toEqual(['en-US']);

    const events: Array<ShipEvent> = [];
    await run(
      runShip({
        plan,
        ios: undefined,
        android: input.android,
        buildTimeout: Duration.minutes(1),
        buildPollInterval: Duration.seconds(30),
        report: (e) => Effect.sync(() => events.push(e)),
      }),
      handler,
    );
    expect(events.map((e) => e._tag)).toEqual(['PlayReleaseNotes']);
    expect(calls.some((c) => c.url.endsWith('/listings'))).toBe(false);
    expect(calls.some((c) => c.method === 'PUT' && c.url.includes('/listings/'))).toBe(false);
    expect(calls.find((c) => c.method === 'PUT' && c.url.includes('/tracks/'))?.body).toContain(
      'Notes',
    );
  });
});

describe('--no-screenshots', () => {
  // An app dir with one local phone screenshot that differs from the live one.
  const appDir = mkdtempSync(join(tmpdir(), 'ship-shots-'));
  mkdirSync(join(appDir, 'shots'));
  writeFileSync(join(appDir, 'shots', '01.png'), 'local');
  const withShots: PlayStoreConfig = {
    ...android('Notes'),
    screenshots: { 'en-US': { phone: 'shots' } },
  };
  const backend = () =>
    makeBackend({
      playImages: { 'en-US/phoneScreenshots': [sha256('live')] },
      trackReleases: [{ status: 'draft', versionCodes: ['7'] }],
    });
  const input = (screenshots: boolean) => ({
    appDir,
    versionString: '1.29.0',
    ios: undefined,
    android: withShots,
    playListing: false,
    screenshots,
  });

  it('plans the differing local screenshot when screenshots are on', async () => {
    const plan = await run(planShip(input(true)), backend().handler);
    expect(plan.play?.screenshots).toHaveLength(1);
  });

  it('reads and uploads no screenshots, but still sets release notes', async () => {
    const { calls, handler } = backend();
    const plan = await run(planShip(input(false)), handler);
    expect(plan.play?.screenshots).toBeUndefined();

    const events: Array<ShipEvent> = [];
    await run(
      runShip({
        plan,
        ios: undefined,
        android: withShots,
        buildTimeout: Duration.minutes(1),
        buildPollInterval: Duration.seconds(30),
        report: (e) => Effect.sync(() => events.push(e)),
      }),
      handler,
    );
    expect(events.map((e) => e._tag)).toEqual(['PlayReleaseNotes']);
    expect(calls.some((c) => c.url.includes('phoneScreenshots'))).toBe(false);
    expect(calls.some((c) => c.url.includes('/upload/androidpublisher/'))).toBe(false);
  });
});

describe('diffAppleSet', () => {
  const live = (...checksums: ReadonlyArray<string>) =>
    checksums.map((checksum, i) => ({ id: `s${i}`, checksum, deliveryState: 'COMPLETE' }));

  it('is unchanged only when every image matches in order', () => {
    expect(diffAppleSet({ live: live('a', 'b'), md5s: ['a', 'b'] }).unchanged).toBe(true);
    expect(diffAppleSet({ live: live('A', 'b'), md5s: ['a', 'b'] }).unchanged).toBe(true);
    expect(diffAppleSet({ live: live('b', 'a'), md5s: ['a', 'b'] })).toEqual({
      remove: [],
      keep: ['s1', 's0'],
      unchanged: false,
    });
  });

  it('keeps matches, removes the rest and uploads what is missing', () => {
    expect(diffAppleSet({ live: live('a', 'x', 'c'), md5s: ['a', 'b', 'c', 'd'] })).toEqual({
      remove: ['s1'],
      keep: ['s0', undefined, 's2', undefined],
      unchanged: false,
    });
  });

  it('claims each live image once when two local files are identical', () => {
    expect(diffAppleSet({ live: live('a'), md5s: ['a', 'a'] }).keep).toEqual(['s0', undefined]);
    expect(diffAppleSet({ live: live('a', 'a'), md5s: ['a'] }).remove).toEqual(['s1']);
  });

  it('never keeps a failed, uncommitted or checksum-less image', () => {
    const shots = [
      { id: 'failed', checksum: 'a', deliveryState: 'FAILED' },
      { id: 'reserved', checksum: 'b', deliveryState: 'AWAITING_UPLOAD' },
      { id: 'blank', deliveryState: 'COMPLETE' },
      { id: 'processing', checksum: 'c', deliveryState: 'UPLOAD_COMPLETE' },
    ];
    expect(diffAppleSet({ live: shots, md5s: ['a', 'b', 'c'] })).toEqual({
      remove: ['failed', 'reserved', 'blank'],
      keep: [undefined, undefined, 'processing'],
      unchanged: false,
    });
  });
});
