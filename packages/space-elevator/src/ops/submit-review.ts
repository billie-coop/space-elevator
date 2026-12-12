import { Effect } from 'effect';
import { type AscBuildDetail, AscClient, type AscReviewSubmission } from '../clients/AscClient';
import { PlayClient, type PlayReleaseNote, type PlayTrackRelease } from '../clients/PlayClient';
import { NotReadyForReview, type StoreError } from '../errors';
import { appleConfigPath, playConfigPath } from '../schema/load';
import type { AppleStoreConfig, PlayStoreConfig } from '../schema/store-config';
import { ASC_EDITABLE_STATES, resolveAppId } from './release';
import { DEFAULT_PLAY_TRACK, matchPlayRelease } from './release-state';

/**
 * `space-elevator submit-review`: send the staged version to review on each
 * store, once `ship` (or `release`) has staged it and the build is up.
 *
 *   App Store: sets the version's release type to MANUAL, so once approved it
 *              waits for `go-live`, then adds it to a review submission (the
 *              open one, or a new one) and submits that.
 *   Play:      puts the uploaded versionCode on the production track with the
 *              What's New from metadata.json and commits, which sends it to
 *              review. With managed publishing on, an approved release waits
 *              for Publish changes in Play Console.
 *
 * The plans only read. Each refuses with {@link NotReadyForReview}, before
 * anything is sent, when the build or listing isn't ready, and reports a
 * version already sent to review (or past it) as nothing to do.
 */

/** App Store version states from which a version can be submitted. */
export const APPLE_SUBMITTABLE_STATES = [...ASC_EDITABLE_STATES, 'READY_FOR_REVIEW'];

/** States of an earlier version that mean the app is already on the store, so this one is an update. */
const APPLE_SHIPPED_STATES = [
  'READY_FOR_SALE',
  'READY_FOR_DISTRIBUTION',
  'REPLACED_WITH_NEW_VERSION',
  'DEVELOPER_REMOVED_FROM_SALE',
  'REMOVED_FROM_SALE',
];

export interface AppleSubmitPlan {
  readonly appId: string;
  readonly versionString: string;
  readonly versionId?: string;
  /** The version's state as App Store Connect gives it. */
  readonly state?: string;
  /** Already sent to review, or past it: there's nothing to send. */
  readonly alreadySubmitted: boolean;
  /** What isn't ready; empty when it can be submitted. */
  readonly problems: ReadonlyArray<string>;
  readonly build?: AscBuildDetail;
  /** The release type now; the submit sets MANUAL when it's anything else. */
  readonly releaseType?: string;
  /** The open review submission to reuse; a new one is made when absent. */
  readonly submission?: AscReviewSubmission;
  /** Locales with What's New on the version. */
  readonly whatsNewLocales: ReadonlyArray<string>;
}

const stateOf = (v: {
  readonly attributes: {
    readonly appVersionState?: string | null;
    readonly appStoreState?: string | null;
  };
}): string => v.attributes.appVersionState ?? v.attributes.appStoreState ?? 'UNKNOWN';

/** Where the App Store version stands with review, and what a submit would do. Read-only. */
export const planAppleSubmitReview = (input: {
  readonly appDir: string;
  readonly ios: AppleStoreConfig;
  readonly versionString: string;
}): Effect.Effect<AppleSubmitPlan, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const { versionString } = input;
    const appId = yield* resolveAppId(input.ios);
    const versions = (yield* asc.getAppStoreVersions(appId)).filter(
      (v) => (v.attributes.platform ?? 'IOS') === 'IOS',
    );
    const version = versions.find((v) => v.attributes.versionString === versionString);
    if (!version) {
      return {
        appId,
        versionString,
        alreadySubmitted: false,
        problems: [
          `App Store Connect has no version ${versionString}: stage it with \`space-elevator ship\` first`,
        ],
        whatsNewLocales: [],
      };
    }
    const state = stateOf(version);
    const releaseType = version.attributes.releaseType ?? undefined;
    const base = {
      appId,
      versionString,
      versionId: version.id,
      state,
      ...(releaseType ? { releaseType } : {}),
    };
    if (!APPLE_SUBMITTABLE_STATES.includes(state)) {
      return {
        ...base,
        alreadySubmitted: true,
        problems:
          state === 'WAITING_FOR_EXPORT_COMPLIANCE'
            ? ["the build's export compliance isn't answered: answer it in App Store Connect"]
            : [],
        whatsNewLocales: [],
      };
    }

    const problems: Array<string> = [];

    const buildId = yield* asc.getVersionBuildId(version.id);
    const build = buildId ? yield* asc.getBuild(buildId) : undefined;
    if (!build) {
      problems.push(`no build attached to ${versionString}: run \`space-elevator ship\``);
    } else {
      const number = `#${build.buildNumber ?? build.id}`;
      if (build.processingState !== 'VALID') {
        problems.push(`build ${number} is ${build.processingState ?? 'not processed'}, not VALID`);
      }
      if (build.usesNonExemptEncryption === undefined) {
        problems.push(
          `build ${number} has no export compliance answer: set ITSAppUsesNonExemptEncryption ` +
            '(Expo: ios.config.usesNonExemptEncryption) and rebuild, or answer it in App Store Connect',
        );
      }
    }

    // What's New: required on an update, and it must be what the files hold.
    const localizations = yield* asc.getVersionLocalizations(version.id);
    const whatsNewLocales = localizations
      .filter((l) => l.attributes.whatsNew?.trim())
      .map((l) => l.attributes.locale);
    const isUpdate = versions.some(
      (v) => v.id !== version.id && APPLE_SHIPPED_STATES.includes(stateOf(v)),
    );
    if (isUpdate) {
      for (const loc of localizations) {
        const live = loc.attributes.whatsNew?.trim() ?? '';
        const local = input.ios.locales[loc.attributes.locale]?.whatsNew?.trim();
        if (!live) {
          problems.push(`no What's New for ${loc.attributes.locale} on App Store Connect`);
        } else if (local !== undefined && local !== live) {
          problems.push(
            `What's New for ${loc.attributes.locale} on App Store Connect differs from ` +
              `${appleConfigPath(input.appDir)}: run \`space-elevator ship\` (or \`release\`) to write it`,
          );
        }
      }
    }

    const open = yield* asc.listOpenReviewSubmissions(appId);
    const holding = open.find((s) => s.appStoreVersionIds.includes(version.id));
    if (holding && holding.state !== 'READY_FOR_REVIEW' && holding.state !== 'UNRESOLVED_ISSUES') {
      return { ...base, alreadySubmitted: true, problems: [], whatsNewLocales };
    }
    const reusable =
      holding ??
      open.find((s) => s.state === 'READY_FOR_REVIEW' || s.state === 'UNRESOLVED_ISSUES');
    const busy = open.find((s) => s !== reusable);
    if (!reusable && busy) {
      problems.push(
        `another review submission is ${busy.state ?? 'open'} (${busy.id}): wait for it, or cancel it in App Store Connect`,
      );
    }

    return {
      ...base,
      alreadySubmitted: false,
      problems,
      ...(build ? { build } : {}),
      ...(reusable ? { submission: reusable } : {}),
      whatsNewLocales,
    };
  });

export interface AppleSubmitResult {
  readonly reviewSubmissionId: string;
  /** True when this run made the review submission. */
  readonly createdSubmission: boolean;
  /** True when this run set the release type to MANUAL. */
  readonly setManualRelease: boolean;
}

const notReady = (
  store: 'apple' | 'google',
  versionString: string,
  problems: ReadonlyArray<string>,
) =>
  new NotReadyForReview({
    store,
    versionString,
    problems,
    message: `${store === 'apple' ? 'App Store' : 'Google Play'} ${versionString} isn't ready for review:\n${problems
      .map((p) => `    ${p}`)
      .join('\n')}`,
  });

/**
 * Submit the planned App Store version for review. Fails with
 * {@link NotReadyForReview} when the plan has problems, having sent nothing;
 * does nothing when it was already submitted.
 */
export const submitAppleForReview = (
  plan: AppleSubmitPlan,
): Effect.Effect<AppleSubmitResult | undefined, StoreError | NotReadyForReview, AscClient> =>
  Effect.gen(function* () {
    if (plan.problems.length > 0)
      return yield* notReady('apple', plan.versionString, plan.problems);
    if (plan.alreadySubmitted || !plan.versionId) return undefined;
    const asc = yield* AscClient;
    const setManualRelease = plan.releaseType !== 'MANUAL';
    if (setManualRelease) {
      yield* asc.updateAppStoreVersion({
        appStoreVersionId: plan.versionId,
        attributes: { releaseType: 'MANUAL' },
      });
    }
    const submission = plan.submission ?? (yield* asc.createReviewSubmission(plan.appId));
    if (!submission.appStoreVersionIds.includes(plan.versionId)) {
      yield* asc.addReviewSubmissionItem({
        reviewSubmissionId: submission.id,
        appStoreVersionId: plan.versionId,
      });
    }
    yield* asc.submitReviewSubmission(submission.id);
    return {
      reviewSubmissionId: submission.id,
      createdSubmission: !plan.submission,
      setManualRelease,
    };
  });

// ---------------------------------------------------------------------------
// Google Play
// ---------------------------------------------------------------------------

/** Play lifecycle states of a production release that has gone to review, or past it. */
const PLAY_SUBMITTED_STATES = [
  'RELEASE_LIFECYCLE_STATE_IN_REVIEW',
  'RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED',
  'RELEASE_LIFECYCLE_STATE_PUBLISHED',
];

export interface PlaySubmitPlan {
  readonly packageName: string;
  readonly versionString: string;
  readonly track: string;
  /** The versionCode going to review, when found. */
  readonly versionCode?: string;
  /** The track the build is on now (where `eas submit` put it). */
  readonly fromTrack?: string;
  /** Already on the track and sent to review, or past it: there's nothing to send. */
  readonly alreadySubmitted: boolean;
  /** Its lifecycle state on the track, when it's there. */
  readonly state?: string;
  /** What isn't ready; empty when it can be submitted. */
  readonly problems: ReadonlyArray<string>;
  /** The release to put on the track. */
  readonly release?: PlayTrackRelease;
}

/**
 * Where the Play release stands with review, and the production release a
 * submit would make. Read-only. The versionCode is `versionCode` when given
 * (app.json's), else the release named for the version on another track.
 */
export const planPlaySubmitReview = (input: {
  readonly appDir: string;
  readonly android: PlayStoreConfig;
  readonly versionString: string;
  readonly versionCode?: string;
  /** 0 < rollout < 1 for a staged rollout; omitted (or 1), everyone. */
  readonly rollout?: number;
  /** Defaults to `production`. */
  readonly track?: string;
}): Effect.Effect<PlaySubmitPlan, StoreError, PlayClient> =>
  Effect.gen(function* () {
    const play = yield* PlayClient;
    const { android, versionString } = input;
    const track = input.track ?? DEFAULT_PLAY_TRACK;
    const base = { packageName: android.packageName, versionString, track };

    const lifecycles = yield* play.listReleaseLifecycles({
      packageName: android.packageName,
      track,
    });
    const onTrack = matchPlayRelease({
      releases: lifecycles,
      versionString,
      ...(input.versionCode ? { versionCode: input.versionCode } : {}),
    });
    if (onTrack && PLAY_SUBMITTED_STATES.includes(onTrack.state)) {
      return {
        ...base,
        ...(onTrack.versionCodes[0] ? { versionCode: onTrack.versionCodes[0] } : {}),
        alreadySubmitted: true,
        state: onTrack.state,
        problems: [],
      };
    }

    const tracks = yield* play.listTracks(android.packageName);
    const candidates = tracks
      .filter((t) => t.track !== track)
      .flatMap((t) =>
        t.releases.map((r) => ({
          track: t.track,
          release: r,
          lifecycle: {
            ...(r.name ? { name: r.name } : {}),
            state: '',
            versionCodes: r.versionCodes,
          },
        })),
      );
    const found = matchPlayRelease({
      releases: candidates.map((c) => c.lifecycle),
      versionString,
      ...(input.versionCode ? { versionCode: input.versionCode } : {}),
    });
    const source = candidates.find((c) => c.lifecycle === found);
    const versionCode =
      input.versionCode ??
      source?.release.versionCodes.reduce((a, b) => (Number(b) > Number(a) ? b : a));

    const problems: Array<string> = [];
    if (!source || !versionCode) {
      problems.push(
        input.versionCode
          ? `versionCode ${input.versionCode} isn't on any Play track: upload the build (eas submit) first`
          : `no Play release for ${versionString} on any track, and app.json has no android.versionCode: upload the build (eas submit) first`,
      );
    }

    const releaseNotes: Array<PlayReleaseNote> = Object.entries(android.locales).flatMap(
      ([language, l]) => (l.whatsNew?.trim() ? [{ language, text: l.whatsNew }] : []),
    );
    if (releaseNotes.length === 0) {
      problems.push(`no What's New in ${playConfigPath(input.appDir)}`);
    }

    const staged = input.rollout !== undefined && input.rollout < 1;
    const release: PlayTrackRelease | undefined = versionCode
      ? {
          name: source?.release.name ?? `${versionCode} (${versionString})`,
          status: staged ? 'inProgress' : 'completed',
          versionCodes: [versionCode],
          ...(staged ? { userFraction: input.rollout } : {}),
          releaseNotes,
        }
      : undefined;

    return {
      ...base,
      ...(versionCode ? { versionCode } : {}),
      ...(source ? { fromTrack: source.track } : {}),
      alreadySubmitted: false,
      ...(onTrack ? { state: onTrack.state } : {}),
      problems,
      ...(release ? { release } : {}),
    };
  });

/**
 * Put the planned release on the track and commit, which sends it to review.
 * Fails with {@link NotReadyForReview} when the plan has problems, having
 * sent nothing; returns false when it was already submitted.
 */
export const submitPlayForReview = (
  plan: PlaySubmitPlan,
): Effect.Effect<boolean, StoreError | NotReadyForReview, PlayClient> =>
  Effect.gen(function* () {
    if (plan.problems.length > 0)
      return yield* notReady('google', plan.versionString, plan.problems);
    if (plan.alreadySubmitted || !plan.release) return false;
    yield* (yield* PlayClient).setTrackRelease({
      packageName: plan.packageName,
      track: plan.track,
      release: plan.release,
    });
    return true;
  });
