import { Clock, Data, Duration, Effect, Schedule } from 'effect';
import { type AscBuild, AscClient } from '../clients/AscClient';
import type { PlayClient, PlayPushResult } from '../clients/PlayClient';
import {
  BuildWaitTimeout,
  StoreConfigError,
  type StoreError,
  type WhatsNewMismatch,
  WhatsNewVersionMismatch,
} from '../errors';
import { appleConfigPath, playConfigPath } from '../schema/load';
import type { AppleStoreConfig, PlayStoreConfig } from '../schema/store-config';
import {
  type ApplePushPlan,
  type ApplePushPreview,
  type ApplePushResult,
  applyApple,
  applyPlay,
  type PlayPushPlan,
  planAppleForVersion,
  planPlay,
  previewAppleForNewVersion,
  previewOf,
} from './push';
import {
  ASC_EDITABLE_STATES,
  ensureReleaseVersion,
  findRenamableVersion,
  type GoogleReleaseResult,
  pickReleaseVersion,
  releaseGoogle,
  resolveAppId,
} from './release';
import {
  type AppleSetResult,
  type PlayImagesUploadOutcome,
  type PlaySetProgress,
  planAppleScreenshots,
  planPlayImages,
  type ResolvedSource,
  resolveSources,
  type ScreenshotSetPlan,
  uploadAppleScreenshots,
  uploadPlayImages,
} from './screenshots-upload';

/**
 * `space-elevator ship` — stage a whole store release in one run, once the native build
 * has been uploaded. In order: refuse stale what's-new, ensure the App Store
 * version, push listing copy into it, wait for the build and attach it, push the
 * Play listing and release notes, then upload screenshots that differ from live.
 * Stops at the manual submit-for-review gate.
 *
 * `planShip` only reads. `runShip` writes, re-reading live state at each step,
 * so a re-run after a failure (or a build-wait timeout) is safe.
 */

// ---------------------------------------------------------------------------
// What's-new version guard
// ---------------------------------------------------------------------------

/** x.y.z not embedded in a longer dotted number (so 1.2.3.4 is not read as 2.3.4). */
const VERSION_PATTERN = /(?<![\d.])\d+\.\d+\.\d+(?!\.?\d)/g;

/**
 * Refuse when any locale's what's-new names a version other than the app's.
 * Notes that name no version (a generic "bug fixes" note) pass.
 */
export const checkWhatsNewVersions = (args: {
  readonly appDir: string;
  readonly versionString: string;
  readonly ios: AppleStoreConfig | undefined;
  readonly android: PlayStoreConfig | undefined;
}): Effect.Effect<void, WhatsNewVersionMismatch> => {
  const notes = [
    ...Object.entries(args.ios?.locales ?? {}).map(([locale, l]) => ({
      file: appleConfigPath(args.appDir),
      locale,
      whatsNew: l.whatsNew,
    })),
    ...Object.entries(args.android?.locales ?? {}).map(([locale, l]) => ({
      file: playConfigPath(args.appDir),
      locale,
      whatsNew: l.whatsNew,
    })),
  ];
  const mismatches: Array<WhatsNewMismatch> = notes.flatMap(({ file, locale, whatsNew }) =>
    [...new Set(whatsNew?.match(VERSION_PATTERN) ?? [])]
      .filter((found) => found !== args.versionString)
      .map((found) => ({ file, locale, found })),
  );
  if (mismatches.length === 0) return Effect.void;
  return Effect.fail(
    new WhatsNewVersionMismatch({
      expected: args.versionString,
      mismatches,
      message:
        `what's-new names a different version than the app (${args.versionString}):\n` +
        mismatches.map((m) => `    ${m.file} ${m.locale}: ${m.found}`).join('\n') +
        '\n  Update the release notes, or set RELEASE_VERSION if the app version is wrong.',
    }),
  );
};

// ---------------------------------------------------------------------------
// Build wait
// ---------------------------------------------------------------------------

/** No VALID build yet: poll again. */
class BuildPending extends Data.TaggedError('BuildPending')<{}> {}

export interface BuildPoll {
  readonly builds: ReadonlyArray<AscBuild>;
  readonly elapsed: Duration.Duration;
}

/**
 * Poll until a VALID build exists for `versionString`. No build at all is not
 * an error: an EAS cloud submit can land well after the run starts.
 */
export const waitForValidBuild = (args: {
  readonly appId: string;
  readonly versionString: string;
  readonly timeout: Duration.Duration;
  readonly interval: Duration.Duration;
  readonly onPending: (poll: BuildPoll) => Effect.Effect<void>;
}): Effect.Effect<AscBuild, StoreError | BuildWaitTimeout, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const startedAt = yield* Clock.currentTimeMillis;

    const timedOut = () => {
      const minutes = Duration.toMinutes(args.timeout);
      return new BuildWaitTimeout({
        versionString: args.versionString,
        minutes,
        message:
          `no processed (VALID) build for ${args.versionString} after ${minutes} min — ` +
          'it may still be processing or not yet submitted. Re-running `ship` is safe.',
      });
    };

    const poll = Effect.gen(function* () {
      const builds = yield* asc.findBuilds({
        appId: args.appId,
        versionString: args.versionString,
      });
      const valid = builds.find((b) => b.processingState === 'VALID');
      if (valid) return valid;
      const now = yield* Clock.currentTimeMillis;
      yield* args.onPending({ builds, elapsed: Duration.millis(now - startedAt) });
      return yield* new BuildPending();
    });

    return yield* poll.pipe(
      Effect.retry({
        schedule: Schedule.spaced(args.interval),
        while: (e) => e._tag === 'BuildPending',
      }),
      Effect.timeoutOrElse({ duration: args.timeout, orElse: () => Effect.fail(timedOut()) }),
      // The schedule never ends, so only the timeout stops the wait.
      Effect.catchTag('BuildPending', () => Effect.fail(timedOut())),
    );
  });

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

export interface ShipInput {
  readonly appDir: string;
  readonly versionString: string;
  /** Undefined skips Apple (creds or config absent). */
  readonly ios: AppleStoreConfig | undefined;
  /** Undefined skips Play (creds or config absent). */
  readonly android: PlayStoreConfig | undefined;
  /** False skips the Play listing push; Play applies listing edits live at once. */
  readonly playListing: boolean;
  /** False leaves the live screenshots alone on both stores: none are read or uploaded. */
  readonly screenshots: boolean;
}

export interface AppleShipPlan {
  readonly appId: string;
  /** The editable version for this release, or undefined when ship will create it. */
  readonly version?: {
    readonly id: string;
    readonly state: string;
    /** Set when ship will rename this version from this number. */
    readonly renameFrom?: string;
  };
  readonly listing: ApplePushPreview;
  /** The exact push when the version exists; a created version is planned after creation. */
  readonly push?: ApplePushPlan;
  readonly whatsNewLocales: ReadonlyArray<string>;
  /** Builds already uploaded for this version, newest first. */
  readonly builds: ReadonlyArray<AscBuild>;
  /** The build already attached to the existing version, if any. */
  readonly attachedBuildId?: string;
  /** Undefined when screenshots are skipped. */
  readonly screenshots?: ReadonlyArray<ScreenshotSetPlan>;
}

export interface PlayShipPlan {
  /** Undefined when the listing push is skipped. */
  readonly push?: PlayPushPlan;
  readonly releaseNoteLanguages: ReadonlyArray<string>;
  /** Undefined when screenshots are skipped. */
  readonly screenshots?: ReadonlyArray<ScreenshotSetPlan>;
}

export interface ShipPlan {
  readonly versionString: string;
  readonly apple?: AppleShipPlan;
  readonly play?: PlayShipPlan;
}

const sourcesOf = (plans: ReadonlyArray<ScreenshotSetPlan>): ReadonlyArray<ResolvedSource> =>
  plans.map((p) => p.source);

const planAppleShip = (args: {
  readonly appDir: string;
  readonly versionString: string;
  readonly ios: AppleStoreConfig;
  readonly screenshots: boolean;
}): Effect.Effect<AppleShipPlan, StoreError, AscClient> =>
  Effect.gen(function* () {
    const { ios, versionString } = args;
    const asc = yield* AscClient;
    const appId = yield* resolveAppId(ios);
    const versions = yield* asc.getAppStoreVersions(appId);
    const existing =
      (yield* pickReleaseVersion({ versions, versionString })) ??
      findRenamableVersion({ versions, versionString });
    const renameFrom =
      existing && existing.attributes.versionString !== versionString
        ? (existing.attributes.versionString ?? '?')
        : undefined;

    // Apple allows one in-flight version per platform, so creating ours would
    // fail; say which one is in the way instead of surfacing a bare 409.
    const inFlight = versions.find(
      (v) =>
        v.id !== existing?.id && ASC_EDITABLE_STATES.includes(v.attributes.appStoreState ?? ''),
    );
    if (inFlight) {
      return yield* new StoreConfigError({
        key: versionString,
        message:
          `App Store version ${inFlight.attributes.versionString} is still editable ` +
          `(${inFlight.attributes.appStoreState}). Ship or rename it in App Store Connect ` +
          `before shipping ${versionString}.`,
      });
    }

    // A new version is seeded from the live one (listing and screenshots), so
    // that is the baseline the preview and the screenshot check compare against.
    const seed =
      versions.find((v) => v.attributes.appStoreState === 'READY_FOR_SALE') ?? versions[0];

    const push = existing
      ? yield* planAppleForVersion({ ios, appId, versionId: existing.id, versionString })
      : undefined;
    const listing = push
      ? previewOf(push)
      : yield* previewAppleForNewVersion({ ios, appId, versionString, seedVersionId: seed?.id });

    const screenshots = args.screenshots
      ? yield* planAppleScreenshots({
          versionId: existing?.id ?? seed?.id,
          sources: yield* resolveSources({
            appDir: args.appDir,
            platform: 'ios',
            locales: Object.keys(ios.locales),
            configured: ios.screenshots,
          }),
        })
      : undefined;

    const builds = yield* asc.findBuilds({ appId, versionString });
    const attachedBuildId = existing ? yield* asc.getVersionBuildId(existing.id) : undefined;

    return {
      appId,
      ...(existing
        ? {
            version: {
              id: existing.id,
              state: existing.attributes.appStoreState ?? '?',
              ...(renameFrom ? { renameFrom } : {}),
            },
          }
        : {}),
      listing,
      ...(push ? { push } : {}),
      whatsNewLocales: Object.entries(ios.locales)
        .filter(([, l]) => l.whatsNew)
        .map(([locale]) => locale),
      builds,
      ...(attachedBuildId ? { attachedBuildId } : {}),
      ...(screenshots ? { screenshots } : {}),
    };
  });

const planPlayShip = (args: {
  readonly appDir: string;
  readonly android: PlayStoreConfig;
  readonly playListing: boolean;
  readonly screenshots: boolean;
}): Effect.Effect<PlayShipPlan, StoreError, PlayClient> =>
  Effect.gen(function* () {
    const { android } = args;
    const push = args.playListing ? yield* planPlay(android) : undefined;
    const screenshots = args.screenshots
      ? yield* planPlayImages({
          android,
          sources: yield* resolveSources({
            appDir: args.appDir,
            platform: 'android',
            locales: Object.keys(android.locales),
            configured: android.screenshots,
          }),
        })
      : undefined;
    return {
      ...(push ? { push } : {}),
      releaseNoteLanguages: Object.entries(android.locales)
        .filter(([, l]) => l.whatsNew)
        .map(([language]) => language),
      ...(screenshots ? { screenshots } : {}),
    };
  });

/** Everything `runShip` would do, without writing. Fails on stale what's-new before any request. */
export const planShip = (
  input: ShipInput,
): Effect.Effect<ShipPlan, StoreError | WhatsNewVersionMismatch, AscClient | PlayClient> =>
  Effect.gen(function* () {
    yield* checkWhatsNewVersions(input);
    const apple = input.ios
      ? yield* planAppleShip({
          appDir: input.appDir,
          versionString: input.versionString,
          ios: input.ios,
          screenshots: input.screenshots,
        })
      : undefined;
    const play = input.android
      ? yield* planPlayShip({
          appDir: input.appDir,
          android: input.android,
          playListing: input.playListing,
          screenshots: input.screenshots,
        })
      : undefined;
    return {
      versionString: input.versionString,
      ...(apple ? { apple } : {}),
      ...(play ? { play } : {}),
    };
  });

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

/** Progress from {@link runShip}, in the order the steps happen. */
export type ShipEvent =
  | {
      readonly _tag: 'AppleVersion';
      readonly versionString: string;
      readonly created: boolean;
      readonly renamedFrom?: string;
    }
  | { readonly _tag: 'AppleListing'; readonly result: ApplePushResult }
  | { readonly _tag: 'BuildPending'; readonly poll: BuildPoll }
  | { readonly _tag: 'BuildAttached'; readonly build: AscBuild }
  | { readonly _tag: 'PlayListing'; readonly result: PlayPushResult }
  | { readonly _tag: 'PlayReleaseNotes'; readonly result: GoogleReleaseResult }
  | { readonly _tag: 'AppleScreenshotsStart'; readonly versionString: string }
  | { readonly _tag: 'AppleScreenshotSet'; readonly set: AppleSetResult }
  | { readonly _tag: 'PlayScreenshotsStart' }
  | { readonly _tag: 'PlayScreenshotSet'; readonly set: PlaySetProgress }
  | { readonly _tag: 'PlayScreenshots'; readonly result: PlayImagesUploadOutcome };

export const runShip = (args: {
  readonly plan: ShipPlan;
  readonly ios: AppleStoreConfig | undefined;
  readonly android: PlayStoreConfig | undefined;
  readonly buildTimeout: Duration.Duration;
  readonly buildPollInterval: Duration.Duration;
  /** The Android build's versionCode; release notes go only onto its release. */
  readonly playVersionCode?: string;
  readonly report: (event: ShipEvent) => Effect.Effect<void>;
}): Effect.Effect<void, StoreError | BuildWaitTimeout, AscClient | PlayClient> =>
  Effect.gen(function* () {
    const { plan, report } = args;
    const { versionString } = plan;

    let appleVersion: { readonly id: string; readonly versionString: string } | undefined;
    if (plan.apple && args.ios) {
      const { appId } = plan.apple;
      const { version, created, renamedFrom } = yield* ensureReleaseVersion({
        appId,
        versionString,
      });
      appleVersion = { id: version.id, versionString };
      yield* report({
        _tag: 'AppleVersion',
        versionString,
        created,
        ...(renamedFrom ? { renamedFrom } : {}),
      });

      const push =
        plan.apple.push && plan.apple.push.versionId === version.id
          ? plan.apple.push
          : yield* planAppleForVersion({
              ios: args.ios,
              appId,
              versionId: version.id,
              versionString,
            });
      yield* report({ _tag: 'AppleListing', result: yield* applyApple(push) });

      const build = yield* waitForValidBuild({
        appId,
        versionString,
        timeout: args.buildTimeout,
        interval: args.buildPollInterval,
        onPending: (poll) => report({ _tag: 'BuildPending', poll }),
      });
      yield* (yield* AscClient).setVersionBuild({
        appStoreVersionId: version.id,
        buildId: build.id,
      });
      yield* report({ _tag: 'BuildAttached', build });
    }

    if (plan.play && args.android) {
      if (plan.play.push) {
        yield* report({ _tag: 'PlayListing', result: yield* applyPlay(plan.play.push) });
      }
      const notes = yield* releaseGoogle({
        android: args.android,
        ...(args.playVersionCode ? { versionCode: args.playVersionCode } : {}),
      });
      yield* report({ _tag: 'PlayReleaseNotes', result: notes });
      if (args.playVersionCode && notes.languages.length > 0 && !notes.committed) {
        return yield* new StoreConfigError({
          key: `versionCode ${args.playVersionCode}`,
          message:
            `Play's ${notes.track} track has no release for versionCode ${args.playVersionCode}. ` +
            'The Android submit has not landed (or failed); resubmit it, then re-run ship.',
        });
      }
    }

    if (appleVersion && args.ios && plan.apple?.screenshots?.length) {
      yield* report({ _tag: 'AppleScreenshotsStart', versionString: appleVersion.versionString });
      yield* uploadAppleScreenshots({
        ios: args.ios,
        sources: sourcesOf(plan.apple.screenshots),
        version: appleVersion,
        onSet: (set) => report({ _tag: 'AppleScreenshotSet', set }),
      });
    }
    if (args.android && plan.play?.screenshots?.length) {
      yield* report({ _tag: 'PlayScreenshotsStart' });
      const result = yield* uploadPlayImages({
        android: args.android,
        sources: sourcesOf(plan.play.screenshots),
        onSet: (set) => report({ _tag: 'PlayScreenshotSet', set }),
      });
      yield* report({ _tag: 'PlayScreenshots', result });
    }
  });
