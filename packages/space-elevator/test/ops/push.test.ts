import { generateKeyPairSync } from 'node:crypto';
import { ConfigProvider, Effect, Layer } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { AppleAuthLive } from '../../src/auth/AppleAuth';
import { GoogleAuthLive } from '../../src/auth/GoogleAuth';
import { type AscClient, AscClientLive } from '../../src/clients/AscClient';
import { type PlayClient, PlayClientLive } from '../../src/clients/PlayClient';
import { HttpClientTest, type HttpRequest, type HttpResponse } from '../../src/http/HttpClient';
import type {
  AppleListing,
  AppleStoreConfig,
  PlayStoreConfig,
} from '../../src/schema/store-config';
import { applyApple, applyPlay, planApple, planPlay } from '../../src/ops/push';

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

interface StoredLocalization {
  readonly id: string;
  readonly attributes: Record<string, string>;
}

/**
 * A stateful ASC + Play backend that records writes so tests can assert them.
 * Same shape as release.test.ts, adapted to the endpoints `push` hits: the
 * appStoreVersionLocalizations + appInfoLocalizations pair on Apple, and the
 * listings/details/commit edit flow on Play. App-info localizations are keyed by
 * appInfo id so a test can prove which appInfo was read.
 */
const makeBackend = (opts: {
  readonly versions?: ReadonlyArray<{
    id: string;
    versionString: string;
    state: string;
    copyright?: string;
  }>;
  readonly versionLocalizations?: ReadonlyArray<StoredLocalization>;
  /** Live categories by appInfo id. */
  readonly categories?: Record<string, { primary?: string; secondary?: string }>;
  /** Live App Review details by version id; a version without one 404s, as Apple does. */
  readonly reviewDetails?: Record<
    string,
    { id: string; attributes: Record<string, string | boolean> }
  >;
  readonly appInfos?: ReadonlyArray<{ id: string; appStoreState?: string }>;
  readonly appInfoLocalizations?: Record<string, ReadonlyArray<StoredLocalization>>;
  readonly playListings?: ReadonlyArray<Record<string, string>>;
  readonly playDetails?: Record<string, string>;
  /** Mimic Apple adding the locale to the editable version when an appInfo localization is created. */
  readonly appInfoCreateAddsVersionLocale?: boolean;
}) => {
  const calls: Array<Recorded> = [];
  const versionLocalizations = [...(opts.versionLocalizations ?? [])];
  const handler = (req: HttpRequest): HttpResponse => {
    const { method, url, body } = req;
    calls.push({ method, url, body });

    // Google OAuth token exchange.
    if (url.includes('oauth2.googleapis.com/token')) {
      return json(200, { access_token: 'ya29.fake', expires_in: 3600, token_type: 'Bearer' });
    }

    // --- App Store Connect reads ---
    if (method === 'GET' && url.includes('/appStoreVersions?')) {
      return json(200, {
        data: (opts.versions ?? []).map((v) => ({
          id: v.id,
          attributes: {
            versionString: v.versionString,
            appStoreState: v.state,
            platform: 'IOS',
            copyright: v.copyright ?? null,
          },
        })),
      });
    }
    const categoriesOf = /\/v1\/appInfos\/([^/?]+)\?include=/.exec(url);
    if (method === 'GET' && categoriesOf) {
      const live = opts.categories?.[categoriesOf[1] ?? ''];
      const rel = (id: string | undefined) => ({ data: id ? { type: 'appCategories', id } : null });
      return json(200, {
        data: {
          id: categoriesOf[1],
          relationships: {
            primaryCategory: rel(live?.primary),
            secondaryCategory: rel(live?.secondary),
          },
        },
      });
    }
    const reviewOf = /\/v1\/appStoreVersions\/([^/]+)\/appStoreReviewDetail$/.exec(url);
    if (method === 'GET' && reviewOf) {
      const live = opts.reviewDetails?.[reviewOf[1] ?? ''];
      return live ? json(200, { data: live }) : json(404, { errors: [{ status: '404' }] });
    }
    if (method === 'GET' && url.endsWith('/appStoreVersionLocalizations')) {
      return json(200, { data: versionLocalizations });
    }
    if (method === 'GET' && url.endsWith('/appInfos')) {
      return json(200, {
        data: (opts.appInfos ?? []).map((info) => ({
          id: info.id,
          attributes: { appStoreState: info.appStoreState ?? null },
        })),
      });
    }
    if (method === 'GET' && url.endsWith('/appInfoLocalizations')) {
      const appInfoId = /\/v1\/appInfos\/([^/]+)\/appInfoLocalizations$/.exec(url)?.[1] ?? '';
      return json(200, { data: opts.appInfoLocalizations?.[appInfoId] ?? [] });
    }

    // --- App Store Connect writes ---
    if (method === 'PATCH' && url.includes('/appStoreVersionLocalizations/')) {
      return json(200, { data: { id: 'patched', attributes: {} } });
    }
    if (method === 'POST' && url.endsWith('/v1/appStoreVersionLocalizations')) {
      return json(201, { data: { id: 'vloc-created' } });
    }
    if (method === 'PATCH' && url.includes('/appInfoLocalizations/')) {
      return json(200, { data: { id: 'patched', attributes: {} } });
    }
    if (
      method === 'PATCH' &&
      /\/v1\/(appInfos|appStoreVersions|appStoreReviewDetails)\/[^/?]+$/.test(url)
    ) {
      return json(200, { data: { id: 'patched', attributes: {} } });
    }
    if (method === 'POST' && url.endsWith('/v1/appStoreReviewDetails')) {
      return json(201, { data: { id: 'review-created' } });
    }
    if (method === 'POST' && url.endsWith('/v1/appInfoLocalizations')) {
      if (opts.appInfoCreateAddsVersionLocale) {
        const locale = parseBody(body).data.attributes.locale ?? '';
        versionLocalizations.push({ id: `vloc-auto-${locale}`, attributes: { locale } });
      }
      return json(201, { data: { id: 'iloc-created' } });
    }

    // --- Google Play edits ---
    if (method === 'POST' && url.endsWith('/edits')) return json(200, { id: 'edit-1' });
    if (method === 'GET' && url.endsWith('/listings')) {
      return json(200, { listings: opts.playListings ?? [] });
    }
    if (method === 'GET' && url.endsWith('/details')) return json(200, opts.playDetails ?? {});
    if (method === 'PUT' && url.includes('/listings/')) return json(200, {});
    if (method === 'PATCH' && url.endsWith('/details')) return json(200, {});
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

const parseBody = (raw: string | Uint8Array | undefined) =>
  JSON.parse(typeof raw === 'string' ? raw : '{}') as {
    data: {
      type: string;
      attributes: Record<string, string>;
      relationships?: Record<string, { data: { type: string; id: string } }>;
    };
  };

const parseAny = (raw: string | Uint8Array | undefined) =>
  JSON.parse(typeof raw === 'string' ? raw : '{}') as {
    data: {
      attributes?: Record<string, string | boolean>;
      relationships?: Record<string, { data: { type: string; id: string } }>;
    };
  };

// ---------------------------------------------------------------------------
// Apple
// ---------------------------------------------------------------------------

const ios = (locales: Record<string, AppleListing>): AppleStoreConfig => ({
  bundleId: 'com.example.app',
  appId: 'app-1',
  locales,
});

/** The live en-US copy both halves of the default backend are seeded with. */
const LIVE = {
  name: 'Example App',
  subtitle: 'Live subtitle',
  privacyPolicyUrl: 'https://example.com/privacy',
  description: 'Live description',
  keywords: 'live,keywords',
  whatsNew: 'Live whats new',
  supportUrl: 'https://example.com/support',
} as const;

/** A live store with a shipped 1.0.0, an editable 1.1.0, and one editable appInfo. */
const appleBackend = (
  overrides: Partial<Parameters<typeof makeBackend>[0]> = {},
): ReturnType<typeof makeBackend> =>
  makeBackend({
    versions: [
      { id: 'ver-live', versionString: '1.0.0', state: 'READY_FOR_SALE' },
      { id: 'ver-next', versionString: '1.1.0', state: 'PREPARE_FOR_SUBMISSION' },
    ],
    versionLocalizations: [
      {
        id: 'vloc-en',
        attributes: {
          locale: 'en-US',
          description: LIVE.description,
          keywords: LIVE.keywords,
          whatsNew: LIVE.whatsNew,
          supportUrl: LIVE.supportUrl,
        },
      },
    ],
    appInfos: [{ id: 'info-1', appStoreState: 'PREPARE_FOR_SUBMISSION' }],
    appInfoLocalizations: {
      'info-1': [
        {
          id: 'iloc-en',
          attributes: {
            locale: 'en-US',
            name: LIVE.name,
            subtitle: LIVE.subtitle,
            privacyPolicyUrl: LIVE.privacyPolicyUrl,
          },
        },
      ],
    },
    ...overrides,
  });

describe('planApple (offline)', () => {
  it('diffs against the editable version, not the live one', async () => {
    const { calls, handler } = appleBackend();
    const plan = await run(
      planApple(ios({ 'en-US': { name: LIVE.name, description: LIVE.description } })),
      handler,
    );

    expect(plan.appId).toBe('app-1');
    expect(plan.versionId).toBe('ver-next');
    expect(plan.versionString).toBe('1.1.0');
    // Localizations were read from the editable version's sub-resource.
    expect(
      calls.some(
        (c) => c.method === 'GET' && c.url.endsWith('/ver-next/appStoreVersionLocalizations'),
      ),
    ).toBe(true);
    expect(calls.some((c) => c.url.includes('/ver-live/'))).toBe(false);
  });

  it('picks the editable appInfo, not the first one', async () => {
    const { calls, handler } = appleBackend({
      appInfos: [
        { id: 'info-live', appStoreState: 'READY_FOR_SALE' },
        { id: 'info-editable', appStoreState: 'PREPARE_FOR_SUBMISSION' },
      ],
      appInfoLocalizations: {
        'info-live': [
          { id: 'iloc-live', attributes: { locale: 'en-US', name: 'Old shipped name' } },
        ],
        'info-editable': [
          { id: 'iloc-editable', attributes: { locale: 'en-US', name: 'Example App' } },
        ],
      },
    });
    const plan = await run(
      planApple(ios({ 'en-US': { name: 'Example App', description: LIVE.description } })),
      handler,
    );

    expect(plan.appInfoId).toBe('info-editable');
    expect(
      calls.some(
        (c) =>
          c.method === 'GET' && c.url.endsWith('/v1/appInfos/info-editable/appInfoLocalizations'),
      ),
    ).toBe(true);
    expect(calls.some((c) => c.url.includes('/appInfos/info-live/'))).toBe(false);
    // The name matches the *editable* appInfo, so there is nothing to change.
    // Diffing against the read-only live appInfo would invent a name change.
    expect(plan.changes).toEqual([]);
    expect(plan.targets).toEqual([]);
  });

  it('fails when no version is editable, pointing at `space-elevator release`', async () => {
    const { handler } = appleBackend({
      versions: [{ id: 'ver-live', versionString: '1.0.0', state: 'READY_FOR_SALE' }],
    });
    const error = await run(
      planApple(ios({ 'en-US': { name: LIVE.name, description: 'x' } })).pipe(Effect.flip),
      handler,
    );
    expect((error as { _tag?: string })._tag).toBe('StoreConfigError');
    expect((error as { message?: string }).message).toContain('space-elevator release');
  });

  it('reports no change for a local field that already equals the live value', async () => {
    const { handler } = appleBackend();
    const plan = await run(
      planApple(
        ios({
          'en-US': {
            name: LIVE.name,
            description: LIVE.description,
            subtitle: 'New subtitle',
          },
        }),
      ),
      handler,
    );

    expect(plan.changes.map((c) => c.path)).toEqual(['ios.en-US.subtitle']);
    expect(plan.changes[0]).toEqual({
      path: 'ios.en-US.subtitle',
      from: LIVE.subtitle,
      to: 'New subtitle',
    });
    // Only the changed field is staged for the write.
    expect(plan.targets[0]?.appInfo).toEqual({ subtitle: 'New subtitle' });
    expect(plan.targets[0]?.version).toEqual({});
  });

  it('never clears live copy for a field the local listing omits', async () => {
    const { calls, handler } = appleBackend();
    // Local listing deliberately omits keywords / subtitle / privacyPolicyUrl,
    // all of which the live store has values for.
    const result = await run(
      planApple(ios({ 'en-US': { name: LIVE.name, description: 'New description' } })).pipe(
        Effect.tap((plan) =>
          Effect.sync(() => {
            expect(plan.changes.map((c) => c.path)).toEqual(['ios.en-US.description']);
            const target = plan.targets[0];
            expect(target?.version).toEqual({ description: 'New description' });
            expect(target?.version).not.toHaveProperty('keywords');
            expect(target?.version).not.toHaveProperty('whatsNew');
            expect(target?.appInfo).toEqual({});
          }),
        ),
        Effect.flatMap(applyApple),
      ),
      handler,
    );

    expect(result.locales).toEqual(['en-US']);
    // The wire payload carries no key for the omitted fields, so ASC leaves the
    // console-written values alone rather than nulling them.
    const versionPatch = parseBody(
      calls.find((c) => c.method === 'PATCH' && c.url.includes('/appStoreVersionLocalizations/'))
        ?.body,
    );
    expect(versionPatch.data.attributes).toEqual({ description: 'New description' });
    // The appInfo half had nothing to say, so it is not written at all.
    expect(
      calls.some((c) => c.method === 'PATCH' && c.url.includes('/appInfoLocalizations/')),
    ).toBe(false);
  });

  it('leaves both localization ids unset for a locale the store does not have', async () => {
    const { handler } = appleBackend();
    const plan = await run(
      planApple(
        ios({
          'en-US': { name: LIVE.name, description: 'New description' },
          'fr-FR': { name: 'Exemple App', description: 'Description FR' },
        }),
      ),
      handler,
    );

    const en = plan.targets.find((t) => t.locale === 'en-US');
    expect(en?.versionLocalizationId).toBe('vloc-en');
    expect(en?.appInfoLocalizationId).toBe('iloc-en');

    const fr = plan.targets.find((t) => t.locale === 'fr-FR');
    expect(fr).toBeDefined();
    expect(fr?.versionLocalizationId).toBeUndefined();
    expect(fr?.appInfoLocalizationId).toBeUndefined();
    expect(plan.changes.map((c) => c.path)).toEqual([
      'ios.en-US.description',
      'ios.fr-FR.name',
      'ios.fr-FR.description',
    ]);
  });

  it('splits fields across the appInfo and appStoreVersion resources', async () => {
    const { handler } = appleBackend();
    // Every field matches the live value *on its own resource*, so a plan that
    // diffed a field against the wrong resource would report a spurious change.
    const unchanged = await run(
      planApple(
        ios({
          'en-US': {
            name: LIVE.name,
            subtitle: LIVE.subtitle,
            privacyPolicyUrl: LIVE.privacyPolicyUrl,
            description: LIVE.description,
            keywords: LIVE.keywords,
            whatsNew: LIVE.whatsNew,
            supportUrl: LIVE.supportUrl,
          },
        }),
      ),
      handler,
    );
    expect(unchanged.changes).toEqual([]);

    // With every field changed, each one is staged onto the resource that owns it.
    const plan = await run(
      planApple(
        ios({
          'en-US': {
            name: 'New name',
            subtitle: 'New subtitle',
            privacyPolicyUrl: 'https://example.com/privacy-v2',
            description: 'New description',
            keywords: 'new,keywords',
            whatsNew: 'New whats new',
            supportUrl: 'https://example.com/help',
          },
        }),
      ),
      handler,
    );
    const target = plan.targets[0];
    expect(Object.keys(target?.appInfo ?? {}).sort()).toEqual([
      'name',
      'privacyPolicyUrl',
      'subtitle',
    ]);
    expect(Object.keys(target?.version ?? {}).sort()).toEqual([
      'description',
      'keywords',
      'supportUrl',
      'whatsNew',
    ]);
  });
});

describe('applyApple (offline)', () => {
  it('patches existing localizations and creates missing ones', async () => {
    const { calls, handler } = appleBackend();
    const result = await run(
      planApple(
        ios({
          'en-US': { name: 'Renamed', description: 'New description' },
          'fr-FR': { name: 'Exemple App', description: 'Description FR' },
        }),
      ).pipe(Effect.flatMap(applyApple)),
      handler,
    );

    expect(result.versionString).toBe('1.1.0');
    expect(result.locales).toEqual(['en-US', 'fr-FR']);
    // The ids are the ones Apple handed back, not synthesised labels.
    expect(result.created).toEqual([
      { resource: 'appInfo', locale: 'fr-FR', id: 'iloc-created' },
      { resource: 'version', locale: 'fr-FR', id: 'vloc-created' },
    ]);

    expect(
      calls.filter((c) => c.method === 'PATCH' && c.url.endsWith('/appInfoLocalizations/iloc-en')),
    ).toHaveLength(1);
    expect(
      calls.filter(
        (c) => c.method === 'PATCH' && c.url.endsWith('/appStoreVersionLocalizations/vloc-en'),
      ),
    ).toHaveLength(1);
    expect(
      calls.filter((c) => c.method === 'POST' && c.url.endsWith('/v1/appInfoLocalizations')),
    ).toHaveLength(1);
    expect(
      calls.filter(
        (c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreVersionLocalizations'),
      ),
    ).toHaveLength(1);
  });

  it('sends locale plus the owning relationship on each create', async () => {
    const { calls, handler } = appleBackend();
    await run(
      planApple(ios({ 'fr-FR': { name: 'Exemple App', description: 'Description FR' } })).pipe(
        Effect.flatMap(applyApple),
      ),
      handler,
    );

    const infoPost = parseBody(
      calls.find((c) => c.method === 'POST' && c.url.endsWith('/v1/appInfoLocalizations'))?.body,
    );
    expect(infoPost.data.type).toBe('appInfoLocalizations');
    expect(infoPost.data.attributes.locale).toBe('fr-FR');
    expect(infoPost.data.attributes.name).toBe('Exemple App');
    expect(infoPost.data.relationships?.appInfo?.data).toEqual({ type: 'appInfos', id: 'info-1' });

    const versionPost = parseBody(
      calls.find((c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreVersionLocalizations'))
        ?.body,
    );
    expect(versionPost.data.type).toBe('appStoreVersionLocalizations');
    expect(versionPost.data.attributes.locale).toBe('fr-FR');
    expect(versionPost.data.attributes.description).toBe('Description FR');
    expect(versionPost.data.relationships?.appStoreVersion?.data).toEqual({
      type: 'appStoreVersions',
      id: 'ver-next',
    });
  });

  it('updates the version locale Apple added when the appInfo locale was created', async () => {
    const { calls, handler } = appleBackend({ appInfoCreateAddsVersionLocale: true });
    const result = await run(
      planApple(ios({ 'fr-FR': { name: 'Exemple App', description: 'Description FR' } })).pipe(
        Effect.flatMap(applyApple),
      ),
      handler,
    );

    expect(result.created).toEqual([{ resource: 'appInfo', locale: 'fr-FR', id: 'iloc-created' }]);
    expect(
      calls.filter(
        (c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreVersionLocalizations'),
      ),
    ).toHaveLength(0);
    const patch = calls.find(
      (c) =>
        c.method === 'PATCH' && c.url.endsWith('/appStoreVersionLocalizations/vloc-auto-fr-FR'),
    );
    expect(parseBody(patch?.body).data.attributes.description).toBe('Description FR');
  });

  it('writes nothing when the plan has no changes', async () => {
    const identical = ios({
      'en-US': {
        name: LIVE.name,
        subtitle: LIVE.subtitle,
        privacyPolicyUrl: LIVE.privacyPolicyUrl,
        description: LIVE.description,
        keywords: LIVE.keywords,
        whatsNew: LIVE.whatsNew,
        supportUrl: LIVE.supportUrl,
      },
    });
    const plan = await run(planApple(identical), appleBackend().handler);
    expect(plan.changes).toEqual([]);
    expect(plan.targets).toEqual([]);

    const { calls, handler } = appleBackend();
    const result = await run(applyApple(plan), handler);

    expect(result.locales).toEqual([]);
    expect(result.created).toEqual([]);
    expect(result.fields).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('categories, copyright and App Review (offline)', () => {
  const listing = { 'en-US': { name: LIVE.name, description: LIVE.description } };
  const withAppLevel = (overrides: Partial<AppleStoreConfig> = {}): AppleStoreConfig => ({
    ...ios(listing),
    primaryCategory: 'WEATHER',
    secondaryCategory: 'TRAVEL',
    copyright: '2026 Example Co.',
    review: {
      contactFirstName: 'Sam',
      contactEmail: 'reviewer@example.com',
      demoAccountRequired: false,
      notes: 'No account needed.',
    },
    ...overrides,
  });

  it('plans only the fields that differ, and reads nothing it writes', async () => {
    const { calls, handler } = appleBackend({
      versions: [
        {
          id: 'ver-next',
          versionString: '1.1.0',
          state: 'PREPARE_FOR_SUBMISSION',
          copyright: '2026 Example Co.',
        },
      ],
      categories: { 'info-1': { primary: 'WEATHER' } },
      reviewDetails: {
        'ver-next': {
          id: 'review-1',
          attributes: {
            contactFirstName: 'Sam',
            demoAccountRequired: true,
            notes: 'Old notes',
          },
        },
      },
    });
    const plan = await run(planApple(withAppLevel()), handler);

    expect(plan.changes.map((c) => c.path)).toEqual([
      'ios.secondaryCategory',
      'ios.review.contactEmail',
      'ios.review.notes',
      'ios.review.demoAccountRequired',
    ]);
    expect(plan.categories).toEqual({ secondaryCategory: 'TRAVEL' });
    expect(plan.copyright).toBeUndefined();
    expect(plan.review).toEqual({
      reviewDetailId: 'review-1',
      attributes: {
        contactEmail: 'reviewer@example.com',
        notes: 'No account needed.',
        demoAccountRequired: false,
      },
    });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('writes categories on the appInfo, copyright on the version, and creates App Review details', async () => {
    const { calls, handler } = appleBackend();
    const result = await run(planApple(withAppLevel()).pipe(Effect.flatMap(applyApple)), handler);

    expect(result.fields).toEqual(['categories', 'copyright', 'review']);

    const categories = calls.find(
      (c) => c.method === 'PATCH' && c.url.endsWith('/v1/appInfos/info-1'),
    );
    expect(parseAny(categories?.body).data.relationships).toEqual({
      primaryCategory: { data: { type: 'appCategories', id: 'WEATHER' } },
      secondaryCategory: { data: { type: 'appCategories', id: 'TRAVEL' } },
    });

    const copyright = calls.find(
      (c) => c.method === 'PATCH' && c.url.endsWith('/v1/appStoreVersions/ver-next'),
    );
    expect(parseAny(copyright?.body).data.attributes).toEqual({
      copyright: '2026 Example Co.',
    });

    const review = calls.find(
      (c) => c.method === 'POST' && c.url.endsWith('/v1/appStoreReviewDetails'),
    );
    const reviewBody = parseAny(review?.body).data;
    expect(reviewBody.attributes).toEqual({
      contactFirstName: 'Sam',
      contactEmail: 'reviewer@example.com',
      notes: 'No account needed.',
      demoAccountRequired: false,
    });
    expect(reviewBody.relationships?.appStoreVersion?.data).toEqual({
      type: 'appStoreVersions',
      id: 'ver-next',
    });
  });

  it('patches existing App Review details and leaves fields the JSON omits alone', async () => {
    const { calls, handler } = appleBackend({
      reviewDetails: {
        'ver-next': {
          id: 'review-1',
          attributes: { contactFirstName: 'Sam', demoAccountPassword: 'secret', notes: 'Old' },
        },
      },
    });
    await run(
      planApple(
        withAppLevel({
          primaryCategory: undefined,
          secondaryCategory: undefined,
          copyright: undefined,
          review: { notes: 'New' },
        }),
      ).pipe(Effect.flatMap(applyApple)),
      handler,
    );

    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.url.replace(/^https:\/\/[^/]+/, '')}`)).toEqual([
      'PATCH /v1/appStoreReviewDetails/review-1',
    ]);
    expect(parseAny(writes[0]?.body).data.attributes).toEqual({ notes: 'New' });
  });
});

// ---------------------------------------------------------------------------
// Google Play
// ---------------------------------------------------------------------------

const androidConfig: PlayStoreConfig = {
  packageName: 'com.example.app',
  defaultLanguage: 'en-US',
  contactEmail: 'hello@example.com',
  contactWebsite: 'https://example.com',
  locales: {
    'en-US': {
      title: 'Example App',
      shortDescription: 'New short description',
      fullDescription: 'Live full description',
      whatsNew: 'Release notes owned by space-elevator release',
    },
    'de-DE': {
      title: 'Example App DE',
      shortDescription: 'Kurz',
      fullDescription: 'Lang',
      whatsNew: 'Neuigkeiten',
    },
  },
};

const playBackend = () =>
  makeBackend({
    playListings: [
      {
        language: 'en-US',
        title: 'Example App',
        shortDescription: 'Live short description',
        fullDescription: 'Live full description',
      },
    ],
    playDetails: { defaultLanguage: 'en-US', contactEmail: 'old@example.com' },
  });

describe('planPlay (offline)', () => {
  it('never writes whatsNew into the listing (it is a track release note)', async () => {
    const { handler } = playBackend();
    const plan = await run(planPlay(androidConfig), handler);

    expect(plan.changes.some((c) => c.path.includes('whatsNew'))).toBe(false);
    for (const listing of plan.listings) {
      expect(listing).not.toHaveProperty('whatsNew');
    }
    expect(JSON.stringify(plan.listings)).not.toContain(
      'Release notes owned by space-elevator release',
    );
    expect(JSON.stringify(plan.changes)).not.toContain('Neuigkeiten');
    expect(plan.listings.map((l) => l.language)).toEqual(['en-US', 'de-DE']);
  });

  it('diffs the contact details and carries only the changed ones into the plan', async () => {
    const { handler } = playBackend();
    const plan = await run(planPlay(androidConfig), handler);

    expect(plan.packageName).toBe('com.example.app');
    expect(plan.changes.map((c) => c.path)).toEqual([
      'android.en-US.shortDescription',
      'android.de-DE.title',
      'android.de-DE.shortDescription',
      'android.de-DE.fullDescription',
      'android.contactEmail',
      'android.contactWebsite',
    ]);
    expect(plan.changes.find((c) => c.path === 'android.contactEmail')).toEqual({
      path: 'android.contactEmail',
      from: 'old@example.com',
      to: 'hello@example.com',
    });
    // defaultLanguage matched live and contactPhone is absent locally, so
    // neither reaches the write.
    expect(plan.details).toEqual({
      contactEmail: 'hello@example.com',
      contactWebsite: 'https://example.com',
    });
  });
});

describe('applyPlay (offline)', () => {
  it('writes every listing and the details before committing, in one edit', async () => {
    const plan = await run(planPlay(androidConfig), playBackend().handler);

    const { calls, handler } = playBackend();
    const result = await run(applyPlay(plan), handler);

    expect(result).toEqual({
      languages: ['en-US', 'de-DE'],
      detailsWritten: true,
      committed: true,
    });

    const sequence = calls
      .filter((c) => c.url.includes('/androidpublisher/'))
      .map((c) => `${c.method} ${c.url.slice(c.url.indexOf('/edits'))}`);
    expect(sequence).toEqual([
      'POST /edits',
      'PUT /edits/edit-1/listings/en-US',
      'PUT /edits/edit-1/listings/de-DE',
      'PATCH /edits/edit-1/details',
      'POST /edits/edit-1:commit',
    ]);
    // No release notes leak onto the listing resource.
    expect(
      calls
        .filter((c) => c.method === 'PUT')
        .map((c) => c.body)
        .join(),
    ).not.toContain('Neuigkeiten');
  });

  it('opens no edit when the plan has no changes', async () => {
    const identical: PlayStoreConfig = {
      packageName: 'com.example.app',
      defaultLanguage: 'en-US',
      contactEmail: 'old@example.com',
      locales: {
        'en-US': {
          title: 'Example App',
          shortDescription: 'Live short description',
          fullDescription: 'Live full description',
          whatsNew: 'Release notes owned by space-elevator release',
        },
      },
    };
    const plan = await run(planPlay(identical), playBackend().handler);
    expect(plan.changes).toEqual([]);
    expect(plan.listings).toEqual([]);
    expect(plan.details).toBeUndefined();

    const { calls, handler } = playBackend();
    const result = await run(applyPlay(plan), handler);

    expect(result).toEqual({ languages: [], detailsWritten: false, committed: false });
    expect(calls.some((c) => c.url.includes('/edits'))).toBe(false);
    expect(calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// App settings: content rights, age rating, price, availability
// ---------------------------------------------------------------------------

const ASC = 'https://api.appstoreconnect.apple.com';

interface LiveSettings {
  readonly contentRights?: string;
  readonly ageRating?: Record<string, string | boolean | null>;
  /** The price in effect; absent means the app has no price schedule (404). */
  readonly price?: { readonly baseTerritory: string; readonly customerPrice: string };
  /** Absent means availability was never set (404). */
  readonly availability?: {
    readonly availableInNewTerritories: boolean;
    readonly territories: ReadonlyArray<{
      readonly territory: string;
      readonly available: boolean;
    }>;
  };
}

/** The default Apple backend plus the settings endpoints, recording every call. */
const settingsBackend = (live: LiveSettings) => {
  const base = appleBackend();
  const calls: Array<Recorded> = [];
  const handler = (req: HttpRequest): HttpResponse => {
    const { method, url, body } = req;
    calls.push({ method, url, body });
    if (method === 'GET' && url.includes('/v1/apps/app-1?fields[apps]=contentRightsDeclaration')) {
      return json(200, {
        data: { id: 'app-1', attributes: { contentRightsDeclaration: live.contentRights ?? null } },
      });
    }
    if (method === 'GET' && url.endsWith('/v1/appInfos/info-1/ageRatingDeclaration')) {
      return json(200, { data: { id: 'age-1', attributes: live.ageRating ?? {} } });
    }
    if (method === 'GET' && url.includes('/v1/apps/app-1/appPriceSchedule')) {
      return live.price
        ? json(200, {
            data: {
              id: 'sched-1',
              relationships: { baseTerritory: { data: { id: live.price.baseTerritory } } },
            },
          })
        : json(404, { errors: [{ status: '404' }] });
    }
    if (method === 'GET' && url.includes('/v1/appPriceSchedules/sched-1/manualPrices')) {
      return json(200, {
        data: [
          {
            id: 'price-old',
            attributes: { startDate: null, endDate: '2020-01-01' },
            relationships: { appPricePoint: { data: { id: 'pp-old' } } },
          },
          {
            id: 'price-now',
            attributes: { startDate: '2020-01-01', endDate: null },
            relationships: { appPricePoint: { data: { id: 'pp-now' } } },
          },
        ],
        included: [
          { type: 'appPricePoints', id: 'pp-old', attributes: { customerPrice: '0.00' } },
          {
            type: 'appPricePoints',
            id: 'pp-now',
            attributes: { customerPrice: live.price?.customerPrice },
          },
        ],
      });
    }
    // Two pages, so the lookup has to follow links.next.
    if (method === 'GET' && url.includes('/v1/apps/app-1/appPricePoints?cursor=2')) {
      return json(200, { data: [{ id: 'pp-199', attributes: { customerPrice: '1.99' } }] });
    }
    if (method === 'GET' && url.includes('/v1/apps/app-1/appPricePoints')) {
      return json(200, {
        data: [{ id: 'pp-099', attributes: { customerPrice: '0.99' } }],
        links: { next: `${ASC}/v1/apps/app-1/appPricePoints?cursor=2` },
      });
    }
    if (method === 'GET' && url.includes('/v1/apps/app-1/appAvailabilityV2')) {
      return live.availability
        ? json(200, {
            data: {
              id: 'avail-1',
              attributes: {
                availableInNewTerritories: live.availability.availableInNewTerritories,
              },
            },
          })
        : json(404, { errors: [{ status: '404' }] });
    }
    if (method === 'GET' && url.includes('/v2/appAvailabilities/avail-1/territoryAvailabilities')) {
      return json(200, {
        data: (live.availability?.territories ?? []).map((t) => ({
          id: `ta-${t.territory}`,
          attributes: { available: t.available },
          relationships: { territory: { data: { id: t.territory } } },
        })),
      });
    }
    if (method === 'GET' && url.includes('/v1/territories')) {
      return json(200, { data: [{ id: 'USA' }, { id: 'CAN' }, { id: 'FRA' }] });
    }
    if (
      (method === 'PATCH' &&
        /\/v1\/(apps|ageRatingDeclarations|territoryAvailabilities)\/[^/?]+$/.test(url)) ||
      (method === 'POST' && /\/v[12]\/(appPriceSchedules|appAvailabilities)$/.test(url))
    ) {
      return json(200, { data: { id: 'written' } });
    }
    return base.handler(req);
  };
  return { calls, handler };
};

/** A paid app's settings: US$1.99, everywhere, rated 4+, third-party content. */
const withSettings = (): AppleStoreConfig => ({
  ...ios({ 'en-US': { name: LIVE.name, description: LIVE.description } }),
  contentRights: 'USES_THIRD_PARTY_CONTENT',
  price: { baseTerritory: 'USA', customerPrice: '1.99' },
  availability: { territories: 'all', availableInNewTerritories: true },
  ageRating: { violenceCartoonOrFantasy: 'NONE', gambling: false, advertising: false },
});

const settingsWrites = (calls: ReadonlyArray<Recorded>) =>
  calls.filter(
    (c) =>
      c.method !== 'GET' &&
      /\/(apps\/|ageRatingDeclarations|appPriceSchedules|appAvailabilities|territoryAvailabilities)/.test(
        c.url,
      ),
  );

describe('app settings (offline)', () => {
  it('reads none of the settings when the config has none', async () => {
    const { calls, handler } = settingsBackend({});
    await run(
      planApple(ios({ 'en-US': { name: LIVE.name, description: LIVE.description } })),
      handler,
    );
    expect(
      calls.some((c) =>
        /contentRightsDeclaration|ageRatingDeclaration|appPriceSchedule|appAvailabilityV2/.test(
          c.url,
        ),
      ),
    ).toBe(false);
  });

  it('plans nothing and writes nothing when every setting already matches', async () => {
    const { calls, handler } = settingsBackend({
      contentRights: 'USES_THIRD_PARTY_CONTENT',
      ageRating: { violenceCartoonOrFantasy: 'NONE', gambling: false, advertising: false },
      price: { baseTerritory: 'USA', customerPrice: '1.99' },
      availability: {
        availableInNewTerritories: true,
        territories: [
          { territory: 'USA', available: true },
          { territory: 'CAN', available: true },
          { territory: 'FRA', available: true },
        ],
      },
    });
    const plan = await run(planApple(withSettings()), handler);
    expect(plan.changes).toEqual([]);
    expect(plan.settings).toEqual({});
    await run(applyApple(plan), handler);
    expect(settingsWrites(calls)).toEqual([]);
  });

  it('sets every setting on an app that has none', async () => {
    const { calls, handler } = settingsBackend({
      ageRating: { violenceCartoonOrFantasy: null, gambling: false, advertising: null },
    });
    const plan = await run(planApple(withSettings()), handler);
    expect(plan.changes).toEqual([
      { path: 'ios.contentRights', to: 'USES_THIRD_PARTY_CONTENT' },
      { path: 'ios.ageRating.violenceCartoonOrFantasy', to: 'NONE' },
      { path: 'ios.ageRating.advertising', to: 'false' },
      { path: 'ios.price', to: '1.99 in USA' },
      { path: 'ios.availability', to: 'all territories, new territories on' },
    ]);

    const result = await run(applyApple(plan), handler);
    expect(result.fields).toEqual(['contentRights', 'ageRating', 'price', 'availability']);
    const writes = settingsWrites(calls);
    const bodyOf = (pattern: RegExp) =>
      JSON.parse(String(writes.find((c) => pattern.test(c.url))?.body ?? '{}'));

    expect(bodyOf(/\/v1\/apps\/app-1$/).data.attributes).toEqual({
      contentRightsDeclaration: 'USES_THIRD_PARTY_CONTENT',
    });
    // Only the answers that differ; `gambling` already matched.
    expect(bodyOf(/ageRatingDeclarations\/age-1$/).data.attributes).toEqual({
      violenceCartoonOrFantasy: 'NONE',
      advertising: false,
    });
    const price = bodyOf(/appPriceSchedules$/);
    expect(price.data.relationships.baseTerritory.data.id).toBe('USA');
    expect(price.included[0].relationships.appPricePoint.data.id).toBe('pp-199');
    const availability = bodyOf(/appAvailabilities$/);
    expect(availability.data.attributes).toEqual({ availableInNewTerritories: true });
    expect(
      availability.included.map(
        (t: {
          attributes: { available: boolean };
          relationships: { territory: { data: { id: string } } };
        }) => [t.relationships.territory.data.id, t.attributes.available],
      ),
    ).toEqual([
      ['USA', true],
      ['CAN', true],
      ['FRA', true],
    ]);
  });

  it('turns on only the territories that are off', async () => {
    const { calls, handler } = settingsBackend({
      availability: {
        availableInNewTerritories: true,
        territories: [
          { territory: 'USA', available: true },
          { territory: 'CAN', available: true },
          { territory: 'FRA', available: false },
        ],
      },
    });
    const config: AppleStoreConfig = {
      ...ios({ 'en-US': { name: LIVE.name, description: LIVE.description } }),
      availability: { territories: 'all', availableInNewTerritories: true },
    };
    const plan = await run(planApple(config), handler);
    expect(plan.changes).toEqual([{ path: 'ios.availability.on', to: 'FRA' }]);
    await run(applyApple(plan), handler);
    const writes = settingsWrites(calls);
    expect(writes.map((c) => `${c.method} ${c.url.replace(ASC, '')}`)).toEqual([
      'PATCH /v1/territoryAvailabilities/ta-FRA',
    ]);
  });

  it('refuses to call availability matching when a territory is missing from the read', async () => {
    const { handler } = settingsBackend({
      availability: {
        availableInNewTerritories: true,
        territories: [{ territory: 'USA', available: true }],
      },
    });
    const config: AppleStoreConfig = {
      ...ios({ 'en-US': { name: LIVE.name, description: LIVE.description } }),
      availability: { territories: 'all', availableInNewTerritories: true },
    };
    const error = await run(planApple(config).pipe(Effect.flip), handler);
    expect((error as { _tag?: string })._tag).toBe('StoreConfigError');
  });

  it('refuses a price App Store Connect has no price point for', async () => {
    const { handler } = settingsBackend({});
    const config: AppleStoreConfig = {
      ...ios({ 'en-US': { name: LIVE.name, description: LIVE.description } }),
      price: { baseTerritory: 'USA', customerPrice: '1.98' },
    };
    const error = await run(planApple(config).pipe(Effect.flip), handler);
    expect((error as { _tag?: string })._tag).toBe('StoreConfigError');
  });
});
