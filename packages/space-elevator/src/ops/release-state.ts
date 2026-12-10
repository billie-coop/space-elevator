import { Clock, Data, Duration, Effect, Schedule } from 'effect';
import { type AscAppStoreVersion, AscClient, type AscPhasedRelease } from '../clients/AscClient';
import { PlayClient, type PlayReleaseLifecycle } from '../clients/PlayClient';
import { LiveWaitTimeout, type StoreError, type StoreName, VersionNotApproved } from '../errors';
import type { AppleStoreConfig, PlayStoreConfig } from '../schema/store-config';
import { resolveAppId } from './release';

/**
 * Library pieces for taking a version live once the stores have approved it.
 * There's no command for this: build your own on top (see the docs' Library
 * page), so the step that differs per store stays yours.
 *
 *   App Store: a version approved with a manual release waits in
 *              PENDING_DEVELOPER_RELEASE. {@link releaseApprovedAppleVersion}
 *              sends the release request, which puts it on sale or starts its
 *              phased release.
 *   Play:      with managed publishing on, an approved release waits as
 *              APPROVED_NOT_PUBLISHED. {@link readPlayReleaseState} sees that,
 *              but Play's API has no call that publishes it: that's Publish
 *              changes in Play Console's Publishing overview.
 *              {@link waitUntilLive} waits for it.
 */

/** Where one store stands with a version. */
export type ReleaseStatus =
  /** Passed review, waiting for someone to release it. */
  | 'approved'
  /** Released, or going out on its own (Apple's scheduled or processing states). */
  | 'live'
  /** Not through review yet: being prepared, waiting, or in review. */
  | 'not-reviewed'
  | 'rejected'
  /** The store has no version or release for this version. */
  | 'missing';

/** Approved or live: the version has passed review. */
export const passedReview = (status: ReleaseStatus): boolean =>
  status === 'approved' || status === 'live';

const APPLE_LIVE = [
  'READY_FOR_DISTRIBUTION',
  'READY_FOR_SALE',
  'PROCESSING_FOR_DISTRIBUTION',
  'PROCESSING_FOR_APP_STORE',
  'PENDING_APPLE_RELEASE',
];
const APPLE_REJECTED = ['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY', 'DEVELOPER_REJECTED'];

/** An App Store version state (`appVersionState`, or the deprecated `appStoreState`) as a status. */
export const appleReleaseStatus = (state: string): ReleaseStatus =>
  state === 'PENDING_DEVELOPER_RELEASE'
    ? 'approved'
    : APPLE_LIVE.includes(state)
      ? 'live'
      : APPLE_REJECTED.includes(state)
        ? 'rejected'
        : 'not-reviewed';

export const PLAY_APPROVED_NOT_PUBLISHED = 'RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED';
export const PLAY_PUBLISHED = 'RELEASE_LIFECYCLE_STATE_PUBLISHED';

/** A Play `releaseLifecycleState` as a status. */
export const playReleaseStatus = (state: string): ReleaseStatus =>
  state === PLAY_APPROVED_NOT_PUBLISHED
    ? 'approved'
    : state === PLAY_PUBLISHED
      ? 'live'
      : state === 'RELEASE_LIFECYCLE_STATE_NOT_APPROVED'
        ? 'rejected'
        : 'not-reviewed';

export interface AppleReleaseState {
  readonly status: ReleaseStatus;
  /** The version's state as App Store Connect gives it. */
  readonly state?: string;
  readonly versionId?: string;
  /** MANUAL, AFTER_APPROVAL or SCHEDULED. Only MANUAL waits in PENDING_DEVELOPER_RELEASE. */
  readonly releaseType?: string;
  /** Set when the version releases in phases over 7 days. */
  readonly phasedRelease?: AscPhasedRelease;
}

export interface PlayReleaseState {
  readonly status: ReleaseStatus;
  readonly track: string;
  /** The release's `releaseLifecycleState`. */
  readonly state?: string;
  readonly release?: PlayReleaseLifecycle;
}

const isIosVersion = (v: AscAppStoreVersion): boolean => (v.attributes.platform ?? 'IOS') === 'IOS';

/** The App Store version for `versionString` and where it stands. Read-only. */
export const readAppleReleaseState = (input: {
  readonly ios: AppleStoreConfig;
  readonly versionString: string;
}): Effect.Effect<AppleReleaseState, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const appId = yield* resolveAppId(input.ios);
    const versions = yield* asc.getAppStoreVersions(appId);
    const version = versions.find(
      (v) => v.attributes.versionString === input.versionString && isIosVersion(v),
    );
    if (!version) return { status: 'missing' };
    const state = version.attributes.appVersionState ?? version.attributes.appStoreState ?? '?';
    const status = appleReleaseStatus(state);
    const phasedRelease = passedReview(status)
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

export interface PlayReleaseQuery {
  readonly android: PlayStoreConfig;
  readonly versionString: string;
  /** Matches the release by versionCode instead of by the version in its name. */
  readonly versionCode?: string;
  /** Defaults to `production`. */
  readonly track?: string;
}

/** The Play release for `versionString` on a track and where it stands. Read-only. */
export const readPlayReleaseState = (
  input: PlayReleaseQuery,
): Effect.Effect<PlayReleaseState, StoreError, PlayClient> =>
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
    return { status: playReleaseStatus(release.state), track, state: release.state, release };
  });

/** A status in words, with the store's own state after it. */
export const describeReleaseState = (s: {
  readonly status: ReleaseStatus;
  readonly state?: string;
}): string => {
  const raw = s.state ? ` (${s.state})` : '';
  switch (s.status) {
    case 'approved':
      return `approved, waiting to be released${raw}`;
    case 'live':
      return `live${raw}`;
    case 'not-reviewed':
      return `not through review yet${raw}`;
    case 'rejected':
      return `rejected${raw}`;
    case 'missing':
      return 'no such version on the store';
  }
};

const notApproved = (input: {
  readonly store: StoreName;
  readonly versionString: string;
  readonly state: { readonly status: ReleaseStatus; readonly state?: string };
}) =>
  new VersionNotApproved({
    store: input.store,
    versionString: input.versionString,
    status: input.state.status,
    message: `${input.store === 'apple' ? 'App Store' : 'Google Play'} ${input.versionString}: ${describeReleaseState(input.state)}`,
  });

export interface ApprovedAppleRelease {
  /** True when this call sent the release request; false when the version was already live. */
  readonly released: boolean;
  /** The state read before releasing. */
  readonly before: AppleReleaseState;
}

/**
 * Release the App Store version for `versionString` if it's approved and
 * waiting (PENDING_DEVELOPER_RELEASE). Does nothing when it's already live.
 * Fails with {@link VersionNotApproved} otherwise, having sent nothing.
 */
export const releaseApprovedAppleVersion = (input: {
  readonly ios: AppleStoreConfig;
  readonly versionString: string;
}): Effect.Effect<ApprovedAppleRelease, StoreError | VersionNotApproved, AscClient> =>
  Effect.gen(function* () {
    const before = yield* readAppleReleaseState(input);
    if (before.status === 'live') return { released: false, before };
    if (before.status !== 'approved' || !before.versionId) {
      return yield* notApproved({
        store: 'apple',
        versionString: input.versionString,
        state: before,
      });
    }
    yield* (yield* AscClient).releaseVersion(before.versionId);
    return { released: true, before };
  });

export interface LiveStates {
  readonly apple?: AppleReleaseState;
  readonly play?: PlayReleaseState;
}

/** Not live everywhere yet: poll again. */
class NotLiveYet extends Data.TaggedError('NotLiveYet')<{ readonly states: LiveStates }> {}

/**
 * Poll until the version is live on every store given (`ios`, `android`, or
 * both), or the timeout runs out. A store that is approved but not live yet
 * is waited for; one that is anything else (not reviewed, rejected, missing)
 * fails at once with {@link VersionNotApproved}.
 */
export const waitUntilLive = (input: {
  readonly versionString: string;
  readonly ios?: AppleStoreConfig;
  readonly android?: Omit<PlayReleaseQuery, 'versionString'>;
  readonly timeout: Duration.Duration;
  readonly interval: Duration.Duration;
  /** Called after each poll that found a store still waiting. */
  readonly onPending?: (poll: {
    readonly states: LiveStates;
    readonly elapsed: Duration.Duration;
  }) => Effect.Effect<void>;
}): Effect.Effect<
  LiveStates,
  StoreError | VersionNotApproved | LiveWaitTimeout,
  AscClient | PlayClient
> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    let last: LiveStates = {};

    const poll = Effect.gen(function* () {
      const apple = input.ios
        ? yield* readAppleReleaseState({ ios: input.ios, versionString: input.versionString })
        : undefined;
      const play = input.android
        ? yield* readPlayReleaseState({ ...input.android, versionString: input.versionString })
        : undefined;
      const states: LiveStates = { ...(apple ? { apple } : {}), ...(play ? { play } : {}) };
      last = states;
      if (apple && !passedReview(apple.status)) {
        return yield* notApproved({
          store: 'apple',
          versionString: input.versionString,
          state: apple,
        });
      }
      if (play && !passedReview(play.status)) {
        return yield* notApproved({
          store: 'google',
          versionString: input.versionString,
          state: play,
        });
      }
      if ((apple?.status ?? 'live') === 'live' && (play?.status ?? 'live') === 'live')
        return states;
      const now = yield* Clock.currentTimeMillis;
      if (input.onPending)
        yield* input.onPending({ states, elapsed: Duration.millis(now - startedAt) });
      return yield* new NotLiveYet({ states });
    });

    const timedOut = () => {
      const minutes = Duration.toMinutes(input.timeout);
      const waiting: Array<StoreName> = [
        ...(last.apple && last.apple.status !== 'live' ? (['apple'] as const) : []),
        ...(last.play && last.play.status !== 'live' ? (['google'] as const) : []),
      ];
      return new LiveWaitTimeout({
        versionString: input.versionString,
        minutes,
        waiting,
        message: `${input.versionString} still wasn't live after ${minutes} min on: ${
          waiting.map((s) => (s === 'apple' ? 'App Store' : 'Google Play')).join(', ') || '?'
        }`,
      });
    };

    return yield* poll.pipe(
      Effect.retry({
        schedule: Schedule.spaced(input.interval),
        while: (e) => e._tag === 'NotLiveYet',
      }),
      Effect.timeoutOrElse({ duration: input.timeout, orElse: () => Effect.fail(timedOut()) }),
      // The schedule never ends, so only the timeout stops the wait.
      Effect.catchTag('NotLiveYet', () => Effect.fail(timedOut())),
    );
  });
