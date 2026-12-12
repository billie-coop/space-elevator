import { Duration, Effect, Option } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import type { AscClient } from '../clients/AscClient';
import type { PlayClient } from '../clients/PlayClient';
import { NotReadyForReview, VersionNotApproved } from '../errors';
import { readExpoAndroidVersionCode, readReleaseVersion } from '../ops/release';
import {
  type AppleReleaseState,
  describeReleaseState,
  type LiveStates,
  type PlayReleaseState,
  readAppleReleaseState,
  readPlayReleaseState,
  releaseApprovedAppleVersion,
  waitUntilLive,
} from '../ops/release-state';
import { checkWhatsNewVersions } from '../ops/ship';
import {
  type AppleSubmitPlan,
  type PlaySubmitPlan,
  planAppleSubmitReview,
  planPlaySubmitReview,
  submitAppleForReview,
  submitPlayForReview,
} from '../ops/submit-review';
import { loadStoreWorkspace } from '../schema/load';
import type { StoreWorkspace } from '../schema/store-config';
import { PLATFORMS } from './ship';
import { confirmWrite, hasAppleCreds, hasGoogleCreds } from './shared';

/**
 * `submit-review`, `status` and `go-live`: the steps after `ship`. Each reads
 * the version from the app (RELEASE_VERSION, the Apple config's versionFile,
 * or app.json) and Play's versionCode from app.json when it's there.
 */

type Program = Effect.Effect<void, unknown, AscClient | PlayClient>;
type Platform = (typeof PLATFORMS)[number];

export const DEFAULT_LIVE_WAIT_MINUTES = 60;
const LIVE_POLL_INTERVAL = Duration.seconds(30);

const appDirArg = Argument.String('app-dir').pipe(
  Argument.withDescription('The app folder that holds stores/ (default: the current folder)'),
  Argument.withDefault('.'),
);
const dryRunFlag = Flag.Boolean('dry-run').pipe(
  Flag.withDescription('Show the plan and send nothing'),
  Flag.withDefault(false),
);
const yesFlag = Flag.Boolean('yes').pipe(
  Flag.withDescription('Send without asking (for CI and agents)'),
  Flag.withDefault(false),
);
const platformFlag = Flag.Literals('platform', PLATFORMS).pipe(
  Flag.withDescription('One store only'),
  Flag.optional,
);

/** The stores to act on: those with credentials and config, narrowed by --platform. */
const storesFor = (ws: StoreWorkspace, platform: Platform | undefined) => ({
  ios: platform !== 'android' && hasAppleCreds() ? ws.ios : undefined,
  android: platform !== 'ios' && hasGoogleCreds() ? ws.android : undefined,
});

const skipped = (platform: Platform | undefined, other: Platform): string =>
  platform === other ? `skipped (--platform=${other})` : 'creds or config absent';

const readVersions = (appDir: string, ws: StoreWorkspace) =>
  Effect.gen(function* () {
    const versionString = yield* readReleaseVersion({
      appDir,
      ios: ws.ios,
      override: process.env.RELEASE_VERSION,
    });
    const versionCode = ws.android ? yield* readExpoAndroidVersionCode(appDir) : undefined;
    return { versionString, versionCode };
  });

// ---------------------------------------------------------------------------
// submit-review
// ---------------------------------------------------------------------------

const printApplePlan = (p: AppleSubmitPlan): void => {
  console.log(`\n🍎 App Store version ${p.versionString}${p.state ? ` (${p.state})` : ''}`);
  if (p.alreadySubmitted && p.problems.length === 0) {
    console.log('   already sent to review: nothing to send');
    return;
  }
  if (p.build) {
    console.log(
      `   build: #${p.build.buildNumber ?? p.build.id} ${p.build.processingState ?? '?'}, export compliance ${
        p.build.usesNonExemptEncryption === undefined ? 'not answered' : 'answered'
      }`,
    );
  }
  if (p.versionId) {
    console.log(
      `   What's New: ${p.whatsNewLocales.length ? p.whatsNewLocales.join(', ') : 'none'}`,
    );
    console.log(
      p.releaseType === 'MANUAL'
        ? '   release: manual (waits for go-live once approved)'
        : `   release: ${p.releaseType ?? '?'} → will set MANUAL (waits for go-live once approved)`,
    );
    console.log(
      p.submission
        ? `   review submission: reuse ${p.submission.id} (${p.submission.state ?? '?'})`
        : '   review submission: new',
    );
  }
  for (const problem of p.problems) console.log(`   ❌ ${problem}`);
};

const printPlayPlan = (p: PlaySubmitPlan): void => {
  console.log(
    `\n🤖 Play ${p.versionString}${p.versionCode ? ` (versionCode ${p.versionCode})` : ''}`,
  );
  if (p.alreadySubmitted) {
    console.log(`   already on ${p.track} and sent to review (${p.state ?? '?'}): nothing to send`);
    return;
  }
  if (p.release) {
    console.log(
      `   ${p.fromTrack ?? '?'} → ${p.track}: "${p.release.name ?? '?'}", ${
        p.release.status === 'inProgress'
          ? `staged rollout to ${Math.round((p.release.userFraction ?? 0) * 100)}%`
          : 'full rollout'
      }`,
    );
    console.log(
      `   release notes: ${(p.release.releaseNotes ?? []).map((n) => n.language).join(', ') || 'none'}`,
    );
    console.log(
      '   committing sends every pending Play change to review with it; with managed publishing on, it waits for Publish changes once approved',
    );
  }
  for (const problem of p.problems) console.log(`   ❌ ${problem}`);
};

const submitReviewProgram = (options: {
  readonly appDir: string;
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly platform: Option.Option<Platform>;
  readonly rollout: Option.Option<number>;
}): Program =>
  Effect.gen(function* () {
    const platform = Option.getOrUndefined(options.platform);
    const rollout = Option.getOrUndefined(options.rollout);
    const ws = yield* loadStoreWorkspace(options.appDir);
    const { versionString, versionCode } = yield* readVersions(options.appDir, ws);
    const { ios, android } = storesFor(ws, platform);
    console.log(`\n========== SUBMIT FOR REVIEW — v${versionString} ==========`);
    yield* checkWhatsNewVersions({ appDir: options.appDir, versionString, ios, android });

    const apple = ios
      ? yield* planAppleSubmitReview({ appDir: options.appDir, ios, versionString })
      : undefined;
    const play = android
      ? yield* planPlaySubmitReview({
          appDir: options.appDir,
          android,
          versionString,
          ...(versionCode ? { versionCode } : {}),
          ...(rollout !== undefined ? { rollout } : {}),
        })
      : undefined;

    if (apple) printApplePlan(apple);
    else console.log(`\n🍎 Apple: ⏭️  ${skipped(platform, 'android')}`);
    if (play) printPlayPlan(play);
    else console.log(`\n🤖 Play: ⏭️  ${skipped(platform, 'ios')}`);

    if (!apple && !play) {
      console.log('\nnothing to submit — no store has both creds and config.');
      return;
    }
    // Refuse before asking: nothing is sent unless every store asked about is ready.
    const notReady = [
      ...(apple?.problems.length
        ? [{ store: 'apple' as const, name: 'App Store', problems: apple.problems }]
        : []),
      ...(play?.problems.length
        ? [{ store: 'google' as const, name: 'Google Play', problems: play.problems }]
        : []),
    ];
    const first = notReady[0];
    if (first) {
      return yield* new NotReadyForReview({
        store: first.store,
        versionString,
        problems: notReady.flatMap((s) => s.problems),
        message: `${versionString} isn't ready for review on ${notReady
          .map((s) => s.name)
          .join(' or ')}; nothing sent (see ❌ above)`,
      });
    }

    const toSend = [
      ...(apple && !apple.alreadySubmitted ? ['App Store'] : []),
      ...(play && !play.alreadySubmitted ? ['Google Play'] : []),
    ];
    if (toSend.length === 0) {
      console.log('\n✅ already sent to review everywhere asked about.');
      return;
    }
    if (options.dryRun) {
      console.log('\n--dry-run — nothing sent.');
      return;
    }
    const confirmed = yield* Effect.promise(() =>
      confirmWrite({
        yes: options.yes,
        what: `${versionString} to review on ${toSend.join(' and ')}`,
      }),
    );
    if (!confirmed) {
      console.log('aborted — nothing sent.');
      return;
    }

    if (apple) {
      const r = yield* submitAppleForReview(apple);
      if (r) {
        console.log(
          `\n🍎 submitted for review (review submission ${r.reviewSubmissionId}${
            r.createdSubmission ? ', new' : ''
          }${r.setManualRelease ? '; release set to manual' : ''})`,
        );
      }
    }
    if (play && (yield* submitPlayForReview(play))) {
      console.log(`\n🤖 ${play.versionCode} on ${play.track}, committed: sent to review`);
    }
    console.log(
      '\n✅ Next: `space-elevator status` to follow review, then `space-elevator go-live` once approved.',
    );
  });

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

const describeApple = (s: AppleReleaseState): string =>
  [
    describeReleaseState(s),
    ...(s.releaseType ? [`release ${s.releaseType}`] : []),
    ...(s.phasedRelease ? [`phased release ${s.phasedRelease.state ?? '?'}`] : []),
  ].join(', ');

const describePlay = (s: PlayReleaseState): string =>
  s.status === 'missing'
    ? `no release for this version on ${s.track}`
    : `${describeReleaseState(s)} on ${s.track}${
        s.release?.versionCodes.length ? `, versionCode ${s.release.versionCodes.join(', ')}` : ''
      }`;

const statusProgram = (options: {
  readonly appDir: string;
  readonly platform: Option.Option<Platform>;
  readonly json: boolean;
}): Program =>
  Effect.gen(function* () {
    const platform = Option.getOrUndefined(options.platform);
    const ws = yield* loadStoreWorkspace(options.appDir);
    const { versionString, versionCode } = yield* readVersions(options.appDir, ws);
    const { ios, android } = storesFor(ws, platform);
    const apple = ios ? yield* readAppleReleaseState({ ios, versionString }) : undefined;
    const play = android
      ? yield* readPlayReleaseState({
          android,
          versionString,
          ...(versionCode ? { versionCode } : {}),
        })
      : undefined;

    if (options.json) {
      console.log(
        JSON.stringify(
          { versionString, ...(apple ? { apple } : {}), ...(play ? { play } : {}) },
          null,
          2,
        ),
      );
      return;
    }
    console.log(`\n${versionString}`);
    console.log(
      `🍎 App Store:   ${apple ? describeApple(apple) : `⏭️  ${skipped(platform, 'android')}`}`,
    );
    console.log(`🤖 Google Play: ${play ? describePlay(play) : `⏭️  ${skipped(platform, 'ios')}`}`);
  });

// ---------------------------------------------------------------------------
// go-live
// ---------------------------------------------------------------------------

const printLivePoll = (poll: {
  readonly states: LiveStates;
  readonly elapsed: Duration.Duration;
}): Effect.Effect<void> =>
  Effect.sync(() => {
    const minutes = Math.floor(Duration.toMinutes(poll.elapsed));
    const parts = [
      ...(poll.states.apple ? [`App Store ${poll.states.apple.status}`] : []),
      ...(poll.states.play ? [`Play ${poll.states.play.status}`] : []),
    ];
    console.log(`   ⏳ ${minutes} min — ${parts.join(', ')}`);
  });

const goLiveProgram = (options: {
  readonly appDir: string;
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly platform: Option.Option<Platform>;
  readonly wait: boolean;
  readonly waitMinutes: number;
}): Program =>
  Effect.gen(function* () {
    const platform = Option.getOrUndefined(options.platform);
    const ws = yield* loadStoreWorkspace(options.appDir);
    const { versionString, versionCode } = yield* readVersions(options.appDir, ws);
    const { ios, android } = storesFor(ws, platform);
    console.log(`\n========== GO LIVE — v${versionString} ==========`);
    if (!ios && !android) {
      console.log('\nnothing to release — no store has both creds and config.');
      return;
    }

    const apple = ios ? yield* readAppleReleaseState({ ios, versionString }) : undefined;
    const playQuery = android ? { android, ...(versionCode ? { versionCode } : {}) } : undefined;
    const play = playQuery
      ? yield* readPlayReleaseState({ ...playQuery, versionString })
      : undefined;

    if (apple) {
      console.log(`\n🍎 App Store: ${describeApple(apple)}`);
      if (apple.status === 'approved') console.log('   → will release it');
    } else console.log(`\n🍎 Apple: ⏭️  ${skipped(platform, 'android')}`);
    if (play) {
      console.log(`\n🤖 Google Play: ${describePlay(play)}`);
      if (play.status === 'approved') {
        console.log(
          "   → Play's API can't publish it: Publish changes in Play Console (Publishing overview). This waits until Play reports it live.",
        );
      }
    } else console.log(`\n🤖 Play: ⏭️  ${skipped(platform, 'ios')}`);

    // Refuse before sending anything unless every store asked about has passed review.
    for (const [store, state] of [
      ['apple', apple],
      ['google', play],
    ] as const) {
      if (state && state.status !== 'approved' && state.status !== 'live') {
        return yield* new VersionNotApproved({
          store,
          versionString,
          status: state.status,
          message: `${store === 'apple' ? 'App Store' : 'Google Play'} ${versionString}: ${describeReleaseState(state)}. Nothing released.`,
        });
      }
    }

    const releaseApple = apple?.status === 'approved';
    if (options.dryRun) {
      console.log('\n--dry-run — nothing released.');
      return;
    }
    if (releaseApple) {
      const confirmed = yield* Effect.promise(() =>
        confirmWrite({ yes: options.yes, what: `${versionString} live on the App Store` }),
      );
      if (!confirmed) {
        console.log('aborted — nothing released.');
        return;
      }
      if (ios) {
        const r = yield* releaseApprovedAppleVersion({ ios, versionString });
        console.log(r.released ? '\n🍎 released' : '\n🍎 already live');
      }
    }

    if (!options.wait) {
      console.log('\n--no-wait — not waiting for the stores to report it live.');
      return;
    }
    console.log(`\nwaiting up to ${options.waitMinutes} min until it's live …`);
    const states = yield* waitUntilLive({
      versionString,
      ...(ios ? { ios } : {}),
      ...(playQuery ? { android: playQuery } : {}),
      timeout: Duration.minutes(options.waitMinutes),
      interval: LIVE_POLL_INTERVAL,
      onPending: printLivePoll,
    });
    console.log(
      `\n✅ ${versionString} is live on ${[
        ...(states.apple ? ['the App Store'] : []),
        ...(states.play ? ['Google Play'] : []),
      ].join(' and ')}.`,
    );
  });

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export const reviewCommands = (guarded: (program: Program) => Program) => [
  Command.make(
    'submit-review',
    {
      appDir: appDirArg,
      dryRun: dryRunFlag,
      yes: yesFlag,
      platform: platformFlag,
      rollout: Flag.Finite('rollout').pipe(
        Flag.filter(
          (n) => n > 0 && n <= 1,
          () => '--rollout needs a fraction of users above 0 and at most 1, e.g. 0.2',
        ),
        Flag.withDescription(
          'Play: a staged rollout to this fraction of users (default: everyone)',
        ),
        Flag.optional,
      ),
    },
    (args) => guarded(submitReviewProgram(args)),
  ).pipe(
    Command.withDescription(
      'Send the staged version to review: App Store (released by hand once approved) and Play production',
    ),
  ),
  Command.make(
    'status',
    {
      appDir: appDirArg,
      platform: platformFlag,
      json: Flag.Boolean('json').pipe(
        Flag.withDescription('Print the states as JSON, for scripts'),
        Flag.withDefault(false),
      ),
    },
    (args) => guarded(statusProgram(args)),
  ).pipe(Command.withDescription("Where the app's version stands with review and release")),
  Command.make(
    'go-live',
    {
      appDir: appDirArg,
      dryRun: dryRunFlag,
      yes: yesFlag,
      platform: platformFlag,
      wait: Flag.Boolean('wait').pipe(
        Flag.withDescription('Wait until the stores report it live (--no-wait to skip)'),
        Flag.withDefault(true),
      ),
      waitMinutes: Flag.Finite('wait-minutes').pipe(
        Flag.filter(
          (n) => n > 0,
          () => '--wait-minutes needs a positive number of minutes',
        ),
        Flag.withDescription('How long to wait until it is live'),
        Flag.withDefault(DEFAULT_LIVE_WAIT_MINUTES),
      ),
    },
    (args) => guarded(goLiveProgram(args)),
  ).pipe(
    Command.withDescription(
      'Release the approved version on the App Store, and wait until it is live on both stores',
    ),
  ),
];
