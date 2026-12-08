import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigProvider, Effect, Layer } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { AppleAuthLive } from '../../src/auth/AppleAuth';
import { GoogleAuthLive } from '../../src/auth/GoogleAuth';
import { type AscClient, AscClientLive } from '../../src/clients/AscClient';
import { type PlayClient, PlayClientLive } from '../../src/clients/PlayClient';
import { HttpClientTest, type HttpRequest, type HttpResponse } from '../../src/http/HttpClient';
import type { AppleStoreConfig, PlayStoreConfig } from '../../src/schema/store-config';
import {
  previewReleaseApple,
  readReleaseVersion,
  readZonVersion,
  releaseApple,
  releaseGoogle,
} from '../../src/ops/release';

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

interface Recorded {
  readonly method: string;
  readonly url: string;
  /** Binary for image uploads; every write this suite asserts on is a string. */
  readonly body?: string | Uint8Array;
}

/** A stateful ASC + Play backend that records writes so tests can assert them. */
const makeBackend = (opts: {
  readonly existingVersions?: ReadonlyArray<{ id: string; versionString: string; state: string }>;
  readonly builds?: ReadonlyArray<{ id: string; version: string; processingState: string }>;
  readonly track?: { releases: ReadonlyArray<Record<string, unknown>> };
  /** Build already attached to each version, by version id. */
  readonly attachedBuilds?: Record<string, string>;
}) => {
  const calls: Array<Recorded> = [];
  const handler = (req: HttpRequest): HttpResponse => {
    const { method, url, body } = req;
    calls.push({ method, url, body });

    // Google OAuth token exchange.
    if (url.includes('oauth2.googleapis.com/token')) {
      return json(200, { access_token: 'ya29.fake', expires_in: 3600, token_type: 'Bearer' });
    }

    // --- App Store Connect ---
    if (method === 'GET' && url.includes('/appStoreVersions?')) {
      return json(200, {
        data: (opts.existingVersions ?? []).map((v) => ({
          id: v.id,
          attributes: { versionString: v.versionString, appStoreState: v.state, platform: 'IOS' },
        })),
      });
    }
    if (method === 'POST' && url.endsWith('/v1/appStoreVersions')) {
      return json(201, {
        data: {
          id: 'ver-new',
          attributes: { versionString: '1.29.0', appStoreState: 'PREPARE_FOR_SUBMISSION' },
        },
      });
    }
    if (method === 'GET' && url.includes('/preReleaseVersions?')) {
      return json(200, {
        data: [{ id: 'pre-1', attributes: { version: '1.29.0', platform: 'IOS' } }],
      });
    }
    if (method === 'GET' && url.includes('/preReleaseVersions/pre-1/builds')) {
      return json(200, {
        data: (opts.builds ?? []).map((b) => ({
          id: b.id,
          attributes: { version: b.version, processingState: b.processingState },
        })),
      });
    }
    if (method === 'GET' && url.endsWith('/appStoreVersionLocalizations')) {
      return json(200, { data: [{ id: 'loc-en', attributes: { locale: 'en-US' } }] });
    }
    if (method === 'PATCH' && url.includes('/appStoreVersionLocalizations/')) {
      return json(200, { data: { id: 'loc-en', attributes: {} } });
    }
    const linkage = /\/v1\/appStoreVersions\/([^/]+)\/relationships\/build$/.exec(url);
    if (method === 'GET' && linkage) {
      const id = opts.attachedBuilds?.[linkage[1] ?? ''];
      return json(200, { data: id ? { type: 'builds', id } : null });
    }
    if (method === 'PATCH' && /\/v1\/appStoreVersions\/[^/?]+$/.test(url)) {
      return json(200, { data: { id: 'ver-new', attributes: {} } });
    }

    // --- Google Play edits ---
    if (method === 'POST' && url.endsWith('/edits')) return json(200, { id: 'edit-1' });
    if (method === 'GET' && url.includes('/tracks/')) {
      return json(200, { track: 'internal', releases: opts.track?.releases ?? [] });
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

const iosConfig: AppleStoreConfig = {
  bundleId: 'com.example.app',
  appId: 'app-1',
  locales: { 'en-US': { name: 'Example App', description: 'x', whatsNew: 'Bug fixes' } },
};

describe('releaseApple (offline)', () => {
  it('creates the version, attaches the VALID build, writes whats-new', async () => {
    const { calls, handler } = makeBackend({
      existingVersions: [],
      builds: [
        { id: 'build-old', version: '40', processingState: 'PROCESSING' },
        { id: 'build-99', version: '41', processingState: 'VALID' },
      ],
    });
    const r = await run(releaseApple({ ios: iosConfig, versionString: '1.29.0' }), handler);

    expect(r.created).toBe(true);
    expect(r.buildAttached?.id).toBe('build-99');
    expect(r.buildPending).toBe(false);
    expect(r.whatsNewLocales).toEqual(['en-US']);

    // version was POSTed, build linkage PATCHed, whats-new PATCHed.
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreVersions'))).toBe(
      true,
    );
    const buildLink = calls.find(
      (c) => c.method === 'PATCH' && /\/appStoreVersions\/[^/]+$/.test(c.url),
    );
    expect(buildLink?.body).toContain('build-99');
    const whatsNew = calls.find(
      (c) => c.method === 'PATCH' && c.url.includes('/appStoreVersionLocalizations/'),
    );
    expect(whatsNew?.body).toContain('Bug fixes');
  });

  it('reuses an editable existing version and reports a still-processing build', async () => {
    const { handler } = makeBackend({
      existingVersions: [{ id: 'ver-1', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' }],
      builds: [{ id: 'b1', version: '1', processingState: 'PROCESSING' }],
    });
    const r = await run(releaseApple({ ios: iosConfig, versionString: '1.29.0' }), handler);
    expect(r.created).toBe(false);
    expect(r.buildAttached).toBeUndefined();
    expect(r.buildPending).toBe(true);
  });

  it("renames Apple's starter version instead of creating a second one", async () => {
    const { calls, handler } = makeBackend({
      existingVersions: [{ id: 'ver-1', versionString: '1.0', state: 'PREPARE_FOR_SUBMISSION' }],
      builds: [{ id: 'build-1', version: '1', processingState: 'VALID' }],
    });
    const r = await run(releaseApple({ ios: iosConfig, versionString: '1.29.0' }), handler);

    expect(r.created).toBe(false);
    expect(r.renamedFrom).toBe('1.0');
    expect(r.versionId).toBe('ver-1');
    expect(r.buildAttached?.id).toBe('build-1');
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreVersions'))).toBe(
      false,
    );
    const rename = calls.find(
      (c) =>
        c.method === 'PATCH' &&
        c.url.endsWith('/appStoreVersions/ver-1') &&
        String(c.body).includes('versionString'),
    );
    expect(JSON.parse(String(rename?.body)).data.attributes.versionString).toBe('1.29.0');
  });

  it('renames a version staged but never submitted, swapping in the new build', async () => {
    const { calls, handler } = makeBackend({
      existingVersions: [{ id: 'ver-1', versionString: '1.28.0', state: 'PREPARE_FOR_SUBMISSION' }],
      attachedBuilds: { 'ver-1': 'build-old' },
      builds: [{ id: 'build-new', version: '2', processingState: 'VALID' }],
    });
    const r = await run(releaseApple({ ios: iosConfig, versionString: '1.29.0' }), handler);

    expect(r.created).toBe(false);
    expect(r.renamedFrom).toBe('1.28.0');
    expect(r.buildAttached?.id).toBe('build-new');
    const attach = calls.find(
      (c) =>
        c.method === 'PATCH' &&
        c.url.endsWith('/appStoreVersions/ver-1') &&
        String(c.body).includes('build-new'),
    );
    expect(attach).toBeDefined();
  });

  it('leaves a version that was submitted alone', async () => {
    const { calls, handler } = makeBackend({
      existingVersions: [{ id: 'ver-1', versionString: '1.28.0', state: 'DEVELOPER_REJECTED' }],
    });
    const r = await run(releaseApple({ ios: iosConfig, versionString: '1.29.0' }), handler);

    expect(r.created).toBe(true);
    expect(r.renamedFrom).toBeUndefined();
    expect(
      calls.some(
        (c) => c.method === 'PATCH' && String(c.body).includes('"versionString":"1.29.0"'),
      ),
    ).toBe(false);
  });

  it('fails when the version exists but is already live (not editable)', async () => {
    const { handler } = makeBackend({
      existingVersions: [{ id: 'ver-1', versionString: '1.29.0', state: 'READY_FOR_SALE' }],
    });
    const error = await run(
      releaseApple({ ios: iosConfig, versionString: '1.29.0' }).pipe(Effect.flip),
      handler,
    );
    expect((error as { _tag?: string })._tag).toBe('StoreConfigError');
  });
});

const androidConfig: PlayStoreConfig = {
  packageName: 'com.example.app',
  locales: {
    'en-US': {
      title: 'Example App',
      shortDescription: 's',
      fullDescription: 'f',
      whatsNew: 'Whats new text',
    },
  },
};

describe('releaseGoogle (offline)', () => {
  it('sets notes on the draft release and commits', async () => {
    const { calls, handler } = makeBackend({
      track: { releases: [{ status: 'draft', name: '42', versionCodes: ['42'] }] },
    });
    const r = await run(releaseGoogle({ android: androidConfig }), handler);

    expect(r.committed).toBe(true);
    expect(r.applied).toBe(1);
    expect(r.languages).toEqual(['en-US']);

    const put = calls.find((c) => c.method === 'PUT' && c.url.includes('/tracks/'));
    expect(put?.body).toContain('Whats new text');
    // versionCodes preserved through the round-trip.
    expect(put?.body).toContain('42');
    expect(calls.some((c) => c.method === 'POST' && c.url.includes(':commit'))).toBe(true);
  });

  it('commits nothing when there is no draft release', async () => {
    const { calls, handler } = makeBackend({ track: { releases: [] } });
    const r = await run(releaseGoogle({ android: androidConfig }), handler);
    expect(r.committed).toBe(false);
    expect(r.applied).toBe(0);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(calls.some((c) => c.url.includes(':commit'))).toBe(false);
  });

  it('with a versionCode, writes only onto that release and never falls back', async () => {
    const { calls, handler } = makeBackend({
      track: {
        releases: [
          { status: 'completed', name: '1.33.0', versionCodes: ['133000'] },
          { status: 'draft', name: '1.34.0', versionCodes: ['134000'] },
        ],
      },
    });
    const r = await run(releaseGoogle({ android: androidConfig, versionCode: '134000' }), handler);
    expect(r.applied).toBe(1);
    expect(r.releases.map((x) => x.name)).toEqual(['1.34.0']);
    const put = JSON.parse(
      String(calls.find((c) => c.method === 'PUT' && c.url.includes('/tracks/'))?.body),
    ) as { releases: Array<{ name: string; releaseNotes?: unknown }> };
    expect(put.releases.find((x) => x.name === '1.33.0')?.releaseNotes).toBeUndefined();
  });

  it('with a versionCode Play does not have, commits nothing', async () => {
    const { calls, handler } = makeBackend({
      track: { releases: [{ status: 'completed', name: '1.33.0', versionCodes: ['133000'] }] },
    });
    const r = await run(releaseGoogle({ android: androidConfig, versionCode: '134000' }), handler);
    expect(r.committed).toBe(false);
    expect(r.versionCode).toBe('134000');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('commits nothing when the JSON has no whats-new', async () => {
    const noNotes: PlayStoreConfig = {
      packageName: 'com.example.app',
      locales: { 'en-US': { title: 'x', shortDescription: 's', fullDescription: 'f' } },
    };
    const { handler } = makeBackend({
      track: { releases: [{ status: 'draft', versionCodes: ['42'] }] },
    });
    const r = await run(releaseGoogle({ android: noNotes }), handler);
    expect(r.committed).toBe(false);
    expect(r.applied).toBe(0);
  });
});

describe('release version source', () => {
  const zon = `.{
    .name = .example,
    .version = "1.4.2",
    .minimum_zig_version = "0.16.0",
}
`;

  /** `<root>/example-mobile` (app dir, with app.json) beside `<root>/core/build.zig.zon`. */
  const makeApps = async () => {
    const root = await mkdtemp(join(tmpdir(), 'space-elevator-version-'));
    const appDir = join(root, 'example-mobile');
    await mkdir(appDir);
    await mkdir(join(root, 'core'));
    await writeFile(join(root, 'core/build.zig.zon'), zon);
    await writeFile(join(appDir, 'app.json'), JSON.stringify({ expo: { version: '9.9.9' } }));
    return appDir;
  };
  const ios = (versionFile?: string): AppleStoreConfig => ({
    bundleId: 'com.example.app',
    ...(versionFile ? { versionFile } : {}),
    locales: {},
  });

  it('reads the package version from a build.zig.zon, not minimum_zig_version', async () => {
    const appDir = await makeApps();
    const v = await Effect.runPromise(readZonVersion({ appDir, path: '../core/build.zig.zon' }));
    expect(v).toBe('1.4.2');
  });

  it('prefers versionFile over app.json, and RELEASE_VERSION over both', async () => {
    const appDir = await makeApps();
    const read = (config: AppleStoreConfig | undefined, override?: string) =>
      Effect.runPromise(readReleaseVersion({ appDir, ios: config, override }));
    expect(await read(ios('../core/build.zig.zon'))).toBe('1.4.2');
    expect(await read(ios())).toBe('9.9.9');
    expect(await read(undefined)).toBe('9.9.9');
    expect(await read(ios('../core/build.zig.zon'), '2.0.0')).toBe('2.0.0');
  });

  it('fails naming the file when it has no version line', async () => {
    const appDir = await makeApps();
    await writeFile(join(appDir, 'empty.zig.zon'), '.{ .name = .x }\n');
    const err = await Effect.runPromise(
      readZonVersion({ appDir, path: 'empty.zig.zon' }).pipe(Effect.flip),
    );
    expect(err.message).toContain('empty.zig.zon');
  });
});

describe('previewReleaseApple (offline)', () => {
  it('reports create + a pending build and writes nothing', async () => {
    const { calls, handler } = makeBackend({
      builds: [{ id: 'b1', version: '1', processingState: 'PROCESSING' }],
    });
    const p = await run(previewReleaseApple({ ios: iosConfig, versionString: '1.29.0' }), handler);
    expect(p.existingState).toBeUndefined();
    expect(p.builds.map((b) => b.processingState)).toEqual(['PROCESSING']);
    expect(p.whatsNewLocales).toEqual(['en-US']);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('reports reuse of an editable version', async () => {
    const { handler } = makeBackend({
      existingVersions: [{ id: 'v1', versionString: '1.29.0', state: 'PREPARE_FOR_SUBMISSION' }],
    });
    const p = await run(previewReleaseApple({ ios: iosConfig, versionString: '1.29.0' }), handler);
    expect(p.existingState).toBe('PREPARE_FOR_SUBMISSION');
    expect(p.renameFrom).toBeUndefined();
  });

  it('reports a rename of a starter version and writes nothing', async () => {
    const { calls, handler } = makeBackend({
      existingVersions: [{ id: 'v1', versionString: '1.0', state: 'PREPARE_FOR_SUBMISSION' }],
    });
    const p = await run(previewReleaseApple({ ios: iosConfig, versionString: '1.29.0' }), handler);
    expect(p.renameFrom).toBe('1.0');
    expect(p.existingState).toBe('PREPARE_FOR_SUBMISSION');
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
});
