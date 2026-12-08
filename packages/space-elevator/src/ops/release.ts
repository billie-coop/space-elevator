import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Effect, Schema } from 'effect';
import { type AscAppStoreVersion, type AscBuild, AscClient } from '../clients/AscClient';
import { PlayClient, type PlayReleaseNote, type PlayReleaseSummary } from '../clients/PlayClient';
import { StoreConfigError, type StoreError } from '../errors';
import {
  type AppleStoreConfig,
  type PlayStoreConfig,
  ZON_VERSION_PATTERN,
} from '../schema/store-config';

/**
 * `space-elevator release` — stage the next store release from the per-app metadata JSON,
 * stopping at the manual go/no-go gate (a person submits for review).
 *
 *   iOS:     find/create the App Store version, attach the processed build,
 *            write what's-new from the JSON. Stops before "submit for review".
 *   Android: write release notes from the JSON onto the draft internal release
 *            that `eas submit` created. Stops before promote-to-production.
 *
 * Builds never run here — EAS owns building/uploading; this only drives the
 * all-API listing/version orchestration once a build is up.
 */

/** App Store version states in which metadata/build can still be edited. */
export const ASC_EDITABLE_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
];

export interface AppleReleaseResult {
  readonly appId: string;
  readonly versionId: string;
  readonly versionString: string;
  /** True when this run created the App Store version (vs reused an editable one). */
  readonly created: boolean;
  /** The number the reused version had before this run renamed it. */
  readonly renamedFrom?: string;
  /** Set when a processed (VALID) build was found and attached. */
  readonly buildAttached?: { readonly id: string; readonly buildNumber?: string };
  /** A build exists for this version but is still processing — re-run shortly. */
  readonly buildPending: boolean;
  /** Locales whose what's-new was written from the JSON. */
  readonly whatsNewLocales: ReadonlyArray<string>;
}

/** The parts of an Expo `app.json` a release reads. */
const ExpoAppJson = Schema.fromJsonString(
  Schema.Struct({
    expo: Schema.Struct({
      version: Schema.optional(Schema.String),
      android: Schema.optional(Schema.Struct({ versionCode: Schema.optional(Schema.Finite) })),
    }),
  }),
);

const readAppJson = (appDir: string) => {
  const path = resolve(appDir, 'app.json');
  const fail = (cause: unknown) =>
    new StoreConfigError({
      key: 'app.json',
      message: `could not read ${appDir}/app.json: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    });
  return Effect.try({ try: () => readFileSync(path, 'utf8'), catch: fail }).pipe(
    Effect.flatMap((text) => Schema.decodeEffect(ExpoAppJson)(text).pipe(Effect.mapError(fail))),
  );
};

/** Read `<appDir>/app.json` → `expo.version` (the marketing version the app was built with). */
export const readExpoVersion = (appDir: string): Effect.Effect<string, StoreConfigError> =>
  readAppJson(appDir).pipe(
    Effect.flatMap(({ expo }) =>
      expo.version
        ? Effect.succeed(expo.version)
        : Effect.fail(
            new StoreConfigError({
              key: 'expo.version',
              message: `could not read version from ${appDir}/app.json: expo.version missing`,
            }),
          ),
    ),
  );

/** `.version = "x.y.z"` from a `build.zig.zon`, `path` relative to the app dir. */
export const readZonVersion = (input: {
  readonly appDir: string;
  readonly path: string;
}): Effect.Effect<string, StoreConfigError> =>
  Effect.try({
    try: () => {
      const version = ZON_VERSION_PATTERN.exec(
        readFileSync(resolve(input.appDir, input.path), 'utf8'),
      )?.[1];
      if (!version) throw new Error('no `.version = "…"` line');
      return version;
    },
    catch: (cause) =>
      new StoreConfigError({
        key: 'versionFile',
        message: `could not read version from ${input.appDir}/${input.path}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      }),
  });

/**
 * The marketing version a release targets: `RELEASE_VERSION` when set, else the
 * Apple config's `versionFile`, else `app.json` `expo.version`.
 */
export const readReleaseVersion = (input: {
  readonly appDir: string;
  readonly ios: AppleStoreConfig | undefined;
  readonly override: string | undefined;
}): Effect.Effect<string, StoreConfigError> => {
  if (input.override) return Effect.succeed(input.override);
  const versionFile = input.ios?.versionFile;
  return versionFile
    ? readZonVersion({ appDir: input.appDir, path: versionFile })
    : readExpoVersion(input.appDir);
};

/** The ASC app id from config, or looked up by bundle id when `pull` has not filled it in. */
export const resolveAppId = (ios: AppleStoreConfig): Effect.Effect<string, StoreError, AscClient> =>
  Effect.gen(function* () {
    if (ios.appId) return ios.appId;
    const app = yield* (yield* AscClient).getAppByBundleId(ios.bundleId);
    if (!app) {
      return yield* new StoreConfigError({
        key: ios.bundleId,
        message: `no App Store Connect app found for bundleId ${ios.bundleId}`,
      });
    }
    return app.id;
  });

/**
 * The App Store version for `versionString` among `versions`, or `undefined`
 * when it has yet to be created. Fails when it exists but is no longer editable.
 */
export const pickReleaseVersion = (input: {
  readonly versions: ReadonlyArray<AscAppStoreVersion>;
  readonly versionString: string;
}): Effect.Effect<AscAppStoreVersion | undefined, StoreConfigError> => {
  const existing = input.versions.find((v) => v.attributes.versionString === input.versionString);
  if (!existing) return Effect.undefined;
  const state = existing.attributes.appStoreState ?? 'UNKNOWN';
  return ASC_EDITABLE_STATES.includes(state)
    ? Effect.succeed(existing)
    : Effect.fail(
        new StoreConfigError({
          key: input.versionString,
          message: `App Store version ${input.versionString} already exists in state ${state} (not editable)`,
        }),
      );
};

/**
 * An App Store version under another number that can simply become
 * `versionString`: one never submitted for review, like the "1.0" Apple makes
 * with a new app or a release staged and then superseded. Its build, if any,
 * is replaced when the release attaches its own. A version that has been
 * submitted is a real release, left alone.
 */
export const findRenamableVersion = (input: {
  readonly versions: ReadonlyArray<AscAppStoreVersion>;
  readonly versionString: string;
}): AscAppStoreVersion | undefined =>
  input.versions.find(
    (v) =>
      v.attributes.versionString !== input.versionString &&
      v.attributes.appStoreState === 'PREPARE_FOR_SUBMISSION',
  );

export interface EnsuredReleaseVersion {
  readonly version: AscAppStoreVersion;
  readonly created: boolean;
  /** The number the version had before this run renamed it. */
  readonly renamedFrom?: string;
}

/**
 * Reuse the editable App Store version for `versionString`, else rename one
 * {@link findRenamableVersion} allows, else create it.
 */
export const ensureReleaseVersion = (input: {
  readonly appId: string;
  readonly versionString: string;
}): Effect.Effect<EnsuredReleaseVersion, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const versions = yield* asc.getAppStoreVersions(input.appId);
    const existing = yield* pickReleaseVersion({ versions, versionString: input.versionString });
    if (existing) return { version: existing, created: false };
    const renamable = findRenamableVersion({
      versions,
      versionString: input.versionString,
    });
    if (renamable) {
      yield* asc.updateAppStoreVersion({
        appStoreVersionId: renamable.id,
        attributes: { versionString: input.versionString },
      });
      return {
        version: {
          ...renamable,
          attributes: { ...renamable.attributes, versionString: input.versionString },
        },
        created: false,
        renamedFrom: renamable.attributes.versionString ?? '?',
      };
    }
    const version = yield* asc.createAppStoreVersion(input);
    return { version, created: true };
  });

export interface AppleReleasePreview {
  readonly appId: string;
  /** State of the existing App Store version; undefined when release would create it. */
  readonly existingState?: string;
  /** Set when release would rename that version from this number. */
  readonly renameFrom?: string;
  /** Builds uploaded for this version, newest first. */
  readonly builds: ReadonlyArray<AscBuild>;
  readonly whatsNewLocales: ReadonlyArray<string>;
}

/** What {@link releaseApple} would do, read-only. Fails like it would on a non-editable version. */
export const previewReleaseApple = (input: {
  readonly ios: AppleStoreConfig;
  readonly versionString: string;
}): Effect.Effect<AppleReleasePreview, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const appId = yield* resolveAppId(input.ios);
    const versions = yield* asc.getAppStoreVersions(appId);
    const existing = yield* pickReleaseVersion({ versions, versionString: input.versionString });
    const renamable = existing
      ? undefined
      : findRenamableVersion({ versions, versionString: input.versionString });
    const target = existing ?? renamable;
    const builds = yield* asc.findBuilds({ appId, versionString: input.versionString });
    return {
      appId,
      ...(target ? { existingState: target.attributes.appStoreState ?? '?' } : {}),
      ...(renamable ? { renameFrom: renamable.attributes.versionString ?? '?' } : {}),
      builds,
      whatsNewLocales: Object.entries(input.ios.locales)
        .filter(([, l]) => l.whatsNew)
        .map(([locale]) => locale),
    };
  });

/** `<appDir>/app.json` → `expo.android.versionCode`, if set. */
export const readExpoAndroidVersionCode = (
  appDir: string,
): Effect.Effect<string | undefined, StoreConfigError> =>
  readAppJson(appDir).pipe(
    Effect.map(({ expo }) => {
      const code = expo.android?.versionCode;
      return code === undefined ? undefined : String(code);
    }),
  );

export const releaseApple = (input: {
  readonly ios: AppleStoreConfig;
  readonly versionString: string;
}): Effect.Effect<AppleReleaseResult, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const { ios, versionString } = input;

    const appId = yield* resolveAppId(ios);
    const { version, created, renamedFrom } = yield* ensureReleaseVersion({
      appId,
      versionString,
    });
    const versionId = version.id;

    // Attach the processed build (by marketing version). Only VALID is attachable.
    const builds = yield* asc.findBuilds({ appId, versionString });
    const valid = builds.find((b) => b.processingState === 'VALID');
    let buildAttached: AppleReleaseResult['buildAttached'];
    let buildPending = false;
    if (valid) {
      yield* asc.setVersionBuild({ appStoreVersionId: versionId, buildId: valid.id });
      buildAttached = { id: valid.id, buildNumber: valid.buildNumber };
    } else if (builds.length > 0) {
      buildPending = true;
    }

    // Write what's-new onto each version localization we have copy for.
    const locs = yield* asc.getVersionLocalizations(versionId);
    const whatsNewLocales: Array<string> = [];
    for (const loc of locs) {
      const whatsNew = ios.locales[loc.attributes.locale]?.whatsNew;
      if (whatsNew) {
        yield* asc.updateVersionLocalization({ localizationId: loc.id, attributes: { whatsNew } });
        whatsNewLocales.push(loc.attributes.locale);
      }
    }

    return {
      appId,
      versionId,
      versionString,
      created,
      ...(renamedFrom ? { renamedFrom } : {}),
      buildAttached,
      buildPending,
      whatsNewLocales,
    };
  });

export interface GoogleReleaseResult {
  readonly track: string;
  readonly applied: number;
  readonly committed: boolean;
  readonly releases: ReadonlyArray<PlayReleaseSummary>;
  readonly languages: ReadonlyArray<string>;
  /** The versionCode the notes were limited to, when one was given. */
  readonly versionCode?: string;
}

export const releaseGoogle = (input: {
  readonly android: PlayStoreConfig;
  readonly track?: string;
  /** Write only onto the release with this versionCode; omitted, any draft (or the newest). */
  readonly versionCode?: string;
}): Effect.Effect<GoogleReleaseResult, StoreError, PlayClient> =>
  Effect.gen(function* () {
    const play = yield* PlayClient;
    const { android, track = 'internal' } = input;

    const notes: Array<PlayReleaseNote> = [];
    for (const [language, listing] of Object.entries(android.locales)) {
      if (listing.whatsNew) notes.push({ language, text: listing.whatsNew });
    }

    const result = yield* play.setTrackReleaseNotes({
      packageName: android.packageName,
      track,
      notes,
      ...(input.versionCode ? { versionCode: input.versionCode } : {}),
    });

    return {
      track: result.track,
      applied: result.applied,
      committed: result.committed,
      releases: result.releases,
      languages: notes.map((n) => n.language),
      ...(input.versionCode ? { versionCode: input.versionCode } : {}),
    };
  });
