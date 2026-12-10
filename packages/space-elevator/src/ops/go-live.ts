import { Clock, Data, Duration, Effect, Schedule } from 'effect';
import { type AscAppStoreVersion, AscClient, type AscPhasedRelease } from '../clients/AscClient';
import { PlayClient, type PlayReleaseLifecycle } from '../clients/PlayClient';
import { NotReadyToGoLive, PlayPublishWaitTimeout, type StoreError } from '../errors';
import type { AppleStoreConfig, PlayStoreConfig } from '../schema/store-config';
import { resolveAppId } from './release';

/**
 * `space-elevator go-live`: make a version that has passed review available on
 * both stores, and refuse while either store hasn't approved it.
 *
 *   App Store: a version approved with a manual release waits in
 *              PENDING_DEVELOPER_RELEASE; a release request puts it on sale, or
 *              starts its phased release.
 *   Play:      with managed publishing on, an approved release waits as
 *              APPROVED_NOT_PUBLISHED. Play's API can see that but has no call
 *              that publishes it: that's Publish changes in Play Console's
 *              Publishing overview. go-live names that step and can wait until
 *              Play reports the release published.
 */

/** Where one store stands with the version. */
export type GoLiveStatus =
  /** Passed review, waiting for us to release it. */
  | 'ready'
  /** Already available, or going out on its own (Apple's scheduled or processing states). */
  | 'released'
  /** Not through review yet: being prepared, waiting, or in review. */
  | 'not-reviewed'
  | 'rejected'
  /** The store has no version or release for this version. */
  | 'missing'
  /** The store's credentials are absent, so its state can't be read. */
  | 'unknown';

/** The statuses go-live accepts: anything else stops it before it writes. */
const PASSED_REVIEW: ReadonlyArray<GoLiveStatus> = ['ready', 'released'];

const APPLE_RELEASED = [
  'READY_FOR_DISTRIBUTION',
  'READY_FOR_SALE',
  'PROCESSING_FOR_DISTRIBUTION',
  'PROCESSING_FOR_APP_STORE',
  'PENDING_APPLE_RELEASE',
];
const APPLE_REJECTED = ['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY', 'DEVELOPER_REJECTED'];

/** An App Store version state (`appVersionState`, or the deprecated `appStoreState`) as a status. */
export const appleGoLiveStatus = (state: string): GoLiveStatus =>
  state === 'PENDING_DEVELOPER_RELEASE'
    ? 'ready'
    : APPLE_RELEASED.includes(state)
      ? 'released'
      : APPLE_REJECTED.includes(state)
        ? 'rejected'
        : 'not-reviewed';

export const PLAY_APPROVED = 'RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED';
export const PLAY_PUBLISHED = 'RELEASE_LIFECYCLE_STATE_PUBLISHED';

/** A Play `releaseLifecycleState` as a status. */
export const playGoLiveStatus = (state: string): GoLiveStatus =>
  state === PLAY_APPROVED
    ? 'ready'
    : state === PLAY_PUBLISHED
      ? 'released'
      : state === 'RELEASE_LIFECYCLE_STATE_NOT_APPROVED'
        ? 'rejected'
        : 'not-reviewed';

export interface AppleGoLiveState {
  readonly status: GoLiveStatus;
  /** The version's state as App Store Connect gives it. */
  readonly state?: string;
  readonly versionId?: string;
  /** MANUAL, AFTER_APPROVAL or SCHEDULED. */
  readonly releaseType?: string;
  /** Set when the version releases in phases over 7 days. */
  readonly phasedRelease?: AscPhasedRelease;
}

export interface PlayGoLiveState {
  readonly status: GoLiveStatus;
  readonly track: string;
  /** The release's `releaseLifecycleState`. */
  readonly state?: string;
  readonly release?: PlayReleaseLifecycle;
}

export interface GoLivePlan {
  readonly versionString: string;
  /** Undefined when the App Store isn't part of this run. */
  readonly apple?: AppleGoLiveState;
  readonly play?: PlayGoLiveState;
}

const isIosVersion = (v: AscAppStoreVersion): boolean => (v.attributes.platform ?? 'IOS') === 'IOS';

/** The App Store version for `versionString` and where it stands, read-only. */
export const readAppleGoLive = (input: {
  readonly ios: AppleStoreConfig;
  readonly versionString: string;
}): Effect.Effect<AppleGoLiveState, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const appId = yield* resolveAppId(input.ios);
    const versions = yield* asc.getAppStoreVersions(appId);
    const version = versions.find(
      (v) => v.attributes.versionString === input.versionString && isIosVersion(v),
    );
    if (!version) return { status: 'missing' };
    const state = version.attributes.appVersionState ?? version.attributes.appStoreState ?? '?';
    const status = appleGoLiveStatus(state);
    const phasedRelease =
      status === 'ready' || status === 'released'
        ? yield* asc.getPhasedRelease(version.id)
        : undefined;
    return {
      status,
      state,
      versionId: version.id,
      ...(version.attributes.releaseType ? { releaseType: version.attributes.releaseType } : {}),
      ...(phasedRelease ? { phasedRelease } : {}),
    };
  });

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The release for this version among a track's releases: the one carrying
 * `versionCode` when it's known, else the one whose name holds the version
 * (EAS names them "42 (1.2.0)"). A published match wins over others.
 */
export const matchPlayRelease = (input: {
  readonly releases: ReadonlyArray<PlayReleaseLifecycle>;
  readonly versionString: string;
  readonly versionCode?: string;
}): PlayReleaseLifecycle | undefined => {
  const named = new RegExp(`(?<![\\d.])${escapeRegExp(input.versionString)}(?!\\.?\\d)`);
  const matches = input.releases.filter((r) =>
    input.versionCode ? r.versionCodes.includes(input.versionCode) : named.test(r.name ?? ''),
  );
  return matches.find((r) => r.state === PLAY_PUBLISHED) ?? matches[0];
};

export const DEFAULT_PLAY_TRACK = 'production';

/** The Play release for `versionString` on the track and where it stands, read-only. */
export const readPlayGoLive = (input: {
  readonly android: PlayStoreConfig;
  readonly versionString: string;
  readonly versionCode?: string;
  readonly track?: string;
}): Effect.Effect<PlayGoLiveState, StoreError, PlayClient> =>
  Effect.gen(function* () {
    const track = input.track ?? DEFAULT_PLAY_TRACK;
    const releases = yield* (yield* PlayClient).listReleaseLifecycles({
      packageName: input.android.packageName,
      track,
    });
    const release = matchPlayRelease({
      releases,
      versionString: input.versionString,
      ...(input.versionCode ? { versionCode: input.versionCode } : {}),
    });
    if (!release) return { status: 'missing', track };
    return { status: playGoLiveStatus(release.state), track, state: release.state, release };
  });

/**
 * Read both stores. A store with config but no credentials reads as `unknown`,
 * which go-live refuses: it can't confirm that store has passed review.
 */
export const planGoLive = (input: {
  readonly versionString: string;
  /** The App Store's config when it is part of this run. */
  readonly ios?: AppleStoreConfig;
  readonly android?: PlayStoreConfig;
  readonly appleCreds: boolean;
  readonly googleCreds: boolean;
  readonly versionCode?: string;
  readonly track?: string;
}): Effect.Effect<GoLivePlan, StoreError, AscClient | PlayClient> =>
  Effect.gen(function* () {
    const apple = input.ios
      ? input.appleCreds
        ? yield* readAppleGoLive({ ios: input.ios, versionString: input.versionString })
        : ({ status: 'unknown' } as const)
      : undefined;
    const play = input.android
      ? input.googleCreds
        ? yield* readPlayGoLive({
            android: input.android,
            versionString: input.versionString,
            ...(input.versionCode ? { versionCode: input.versionCode } : {}),
            ...(input.track ? { track: input.track } : {}),
          })
        : ({ status: 'unknown', track: input.track ?? DEFAULT_PLAY_TRACK } as const)
      : undefined;
    return {
      versionString: input.versionString,
      ...(apple ? { apple } : {}),
      ...(play ? { play } : {}),
    };
  });

const describeStatus = (status: GoLiveStatus, state?: string): string => {
  const raw = state ? ` (${state})` : '';
  switch (status) {
    case 'ready':
      return `passed review, waiting to be released${raw}`;
    case 'released':
      return `released${raw}`;
    case 'not-reviewed':
      return `not through review yet${raw}`;
    case 'rejected':
      return `rejected${raw}`;
    case 'missing':
      return 'no such version on the store';
    case 'unknown':
      return 'credentials absent, so its state is unknown';
  }
};

/** One line per store, as go-live prints it. */
export const describeApple = (s: AppleGoLiveState): string => describeStatus(s.status, s.state);
export const describePlay = (s: PlayGoLiveState): string =>
  `${s.track}${s.release?.name ? ` release ${s.release.name}` : ''}: ${describeStatus(s.status, s.state)}`;

/**
 * Refuse unless every store in the plan has passed review. Returns what's left
 * to release; empty when the version is already out everywhere.
 */
export const checkGoLive = (
  plan: GoLivePlan,
): Effect.Effect<{ readonly apple: boolean; readonly play: boolean }, NotReadyToGoLive> => {
  const stores = [
    ...(plan.apple
      ? [{ name: 'App Store', status: plan.apple.status, line: describeApple(plan.apple) }]
      : []),
    ...(plan.play
      ? [{ name: 'Google Play', status: plan.play.status, line: describePlay(plan.play) }]
      : []),
  ];
  const blocked = stores.filter((s) => !PASSED_REVIEW.includes(s.status));
  if (stores.length === 0 || blocked.length > 0) {
    return Effect.fail(
      new NotReadyToGoLive({
        versionString: plan.versionString,
        message:
          stores.length === 0
            ? 'no store to release: neither store is configured for this app'
            : `${plan.versionString} hasn't passed review everywhere, so nothing was released:\n` +
              blocked.map((s) => `    ${s.name}: ${s.line}`).join('\n'),
      }),
    );
  }
  return Effect.succeed({
    apple: plan.apple?.status === 'ready',
    play: plan.play?.status === 'ready',
  });
};

/** Release the App Store version go-live found waiting. Call after {@link checkGoLive}. */
export const releaseAppleVersion = (
  apple: AppleGoLiveState,
): Effect.Effect<void, StoreError, AscClient> =>
  Effect.gen(function* () {
    if (apple.status !== 'ready' || !apple.versionId) return;
    yield* (yield* AscClient).releaseVersion(apple.versionId);
  });

/** Not published on Play yet: poll again. */
class PlayNotPublished extends Data.TaggedError('PlayNotPublished')<{}> {}

/**
 * Poll Play until the release for `versionString` is published (someone
 * pressed Publish changes in Play Console), or the timeout runs out. Fails at
 * once if the release leaves the approved state any other way.
 */
export const waitForPlayPublished = (input: {
  readonly android: PlayStoreConfig;
  readonly versionString: string;
  readonly versionCode?: string;
  readonly track?: string;
  readonly timeout: Duration.Duration;
  readonly interval: Duration.Duration;
  readonly onPending?: (elapsed: Duration.Duration) => Effect.Effect<void>;
}): Effect.Effect<
  PlayGoLiveState,
  StoreError | NotReadyToGoLive | PlayPublishWaitTimeout,
  PlayClient
> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const timedOut = () => {
      const minutes = Duration.toMinutes(input.timeout);
      return new PlayPublishWaitTimeout({
        versionString: input.versionString,
        minutes,
        message:
          `Google Play still hadn't published ${input.versionString} after ${minutes} min. ` +
          'Press Publish changes in Play Console (Publishing overview), then run go-live again to confirm.',
      });
    };

    const poll = Effect.gen(function* () {
      const state = yield* readPlayGoLive(input);
      if (state.status === 'released') return state;
      if (state.status !== 'ready') {
        return yield* new NotReadyToGoLive({
          versionString: input.versionString,
          message: `Google Play ${describePlay(state)} while waiting for it to be published`,
        });
      }
      const now = yield* Clock.currentTimeMillis;
      if (input.onPending) yield* input.onPending(Duration.millis(now - startedAt));
      return yield* new PlayNotPublished();
    });

    return yield* poll.pipe(
      Effect.retry({
        schedule: Schedule.spaced(input.interval),
        while: (e) => e._tag === 'PlayNotPublished',
      }),
      Effect.timeoutOrElse({ duration: input.timeout, orElse: () => Effect.fail(timedOut()) }),
      // The schedule never ends, so only the timeout stops the wait.
      Effect.catchTag('PlayNotPublished', () => Effect.fail(timedOut())),
    );
  });
