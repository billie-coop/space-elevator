import { Duration, Effect, Option } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import type { AscClient } from '../clients/AscClient';
import type { PlayClient } from '../clients/PlayClient';
import {
  type AppleGoLiveState,
  checkGoLive,
  describeApple,
  describePlay,
  planGoLive,
  releaseAppleVersion,
  waitForPlayPublished,
} from '../ops/go-live';
import { readExpoAndroidVersionCode, readReleaseVersion } from '../ops/release';
import { loadStoreWorkspace } from '../schema/load';
import { confirmWrite, hasAppleCreds, hasGoogleCreds, reportFailure, requireCreds } from './shared';

export const DEFAULT_PLAY_WAIT_MINUTES = 30;
const PLAY_POLL_INTERVAL = Duration.seconds(30);
const PLATFORMS = ['ios', 'android'] as const;
type Platform = (typeof PLATFORMS)[number];

const PLAY_PUBLISH_STEP =
  'Play Console → Publishing overview → Publish changes (Play has no API call for this)';

const describePhased = (apple: AppleGoLiveState): string | undefined => {
  if (apple.status !== 'ready') return undefined;
  const phased = apple.phasedRelease;
  return phased
    ? `   phased release: ${phased.state ?? '?'}; releasing starts its 7 days`
    : '   no phased release: releasing makes it available to everyone';
};

export const goLiveProgram = (options: {
  readonly appDir: string;
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly waitMinutes: number;
  /** None releases on both stores. */
  readonly platform: Option.Option<Platform>;
}): Effect.Effect<void, unknown, AscClient | PlayClient> =>
  Effect.gen(function* () {
    const platform = Option.getOrUndefined(options.platform);
    const ws = yield* loadStoreWorkspace(options.appDir);
    const versionString = yield* readReleaseVersion({
      appDir: options.appDir,
      ios: ws.ios,
      override: process.env.RELEASE_VERSION,
    });
    const ios = platform !== 'android' ? ws.ios : undefined;
    const android = platform !== 'ios' ? ws.android : undefined;
    // Apps without an app.json (a versionFile app) match Play's release by name.
    const versionCode = android
      ? yield* readExpoAndroidVersionCode(options.appDir).pipe(
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;

    console.log(`\n========== GO LIVE — v${versionString} ==========`);
    const plan = yield* planGoLive({
      versionString,
      ...(ios ? { ios } : {}),
      ...(android ? { android } : {}),
      appleCreds: hasAppleCreds(),
      googleCreds: hasGoogleCreds(),
      ...(versionCode ? { versionCode } : {}),
    });

    if (plan.apple) {
      console.log(`\n🍎 App Store ${versionString}: ${describeApple(plan.apple)}`);
      const phased = describePhased(plan.apple);
      if (phased) console.log(phased);
    } else
      console.log(
        `\n🍎 App Store: ⏭️  ${platform === 'android' ? 'skipped (--platform android)' : 'no ios config'}`,
      );
    if (plan.play) {
      console.log(`\n🤖 Google Play ${describePlay(plan.play)}`);
      if (plan.play.status === 'ready') console.log(`   to publish: ${PLAY_PUBLISH_STEP}`);
    } else
      console.log(
        `\n🤖 Google Play: ⏭️  ${platform === 'ios' ? 'skipped (--platform ios)' : 'no android config'}`,
      );

    const todo = yield* checkGoLive(plan);
    if (!todo.apple && !todo.play) {
      console.log(`\n✅ ${versionString} is already released everywhere asked. Nothing to do.`);
      return;
    }

    console.log('\nPlan:');
    if (todo.apple) console.log(`   🍎 release App Store version ${versionString} (API)`);
    if (todo.play) {
      console.log(`   🤖 ${PLAY_PUBLISH_STEP}`);
      console.log(
        options.waitMinutes > 0
          ? `      then wait up to ${options.waitMinutes} min for Play to report it published`
          : '      (--wait-minutes 0: not waiting for it)',
      );
    }
    if (options.dryRun) {
      console.log('\n--dry-run — nothing released.');
      return;
    }

    if (todo.apple) {
      const confirmed = yield* Effect.promise(() =>
        confirmWrite({ yes: options.yes, what: `App Store release of ${versionString}` }),
      );
      if (!confirmed) {
        console.log('aborted — nothing released.');
        return;
      }
      yield* releaseAppleVersion(plan.apple ?? { status: 'missing' });
      console.log(
        `\n🍎 released ${versionString} on the App Store${
          plan.apple?.phasedRelease ? ' (phased release started)' : ''
        }`,
      );
    }

    if (todo.play && android) {
      console.log(`\n🤖 Now in Google Play: ${PLAY_PUBLISH_STEP}`);
      if (options.waitMinutes <= 0) {
        console.log('   Run go-live again afterwards to confirm both stores are released.');
        return;
      }
      console.log(`   waiting up to ${options.waitMinutes} min for Play to publish it …`);
      yield* waitForPlayPublished({
        android,
        versionString,
        ...(versionCode ? { versionCode } : {}),
        timeout: Duration.minutes(options.waitMinutes),
        interval: PLAY_POLL_INTERVAL,
        onPending: (elapsed) =>
          Effect.sync(() =>
            console.log(`   … not published yet (${Math.round(Duration.toMinutes(elapsed))} min)`),
          ),
      });
      console.log(`🤖 Google Play published ${versionString}`);
    }

    console.log(`\n✅ ${versionString} is released everywhere asked.`);
  });

export const goLiveCommand = Command.make(
  'go-live',
  {
    appDir: Argument.String('app-dir').pipe(
      Argument.withDescription('The app folder that holds stores/ (default: the current folder)'),
      Argument.withDefault('.'),
    ),
    dryRun: Flag.Boolean('dry-run').pipe(
      Flag.withDescription("Show each store's state and the plan, and release nothing"),
      Flag.withDefault(false),
    ),
    yes: Flag.Boolean('yes').pipe(
      Flag.withDescription('Release without asking (for CI and agents)'),
      Flag.withDefault(false),
    ),
    waitMinutes: Flag.Finite('wait-minutes').pipe(
      Flag.filter(
        (n) => n >= 0,
        () => '--wait-minutes needs 0 or more minutes',
      ),
      Flag.withDescription(
        "How long to wait for Google Play to report the release published (0: don't wait)",
      ),
      Flag.withDefault(DEFAULT_PLAY_WAIT_MINUTES),
    ),
    platform: Flag.Literals('platform', PLATFORMS).pipe(
      Flag.withDescription('Release on one store only'),
      Flag.optional,
    ),
  },
  (args) => requireCreds.pipe(Effect.andThen(goLiveProgram(args)), reportFailure),
).pipe(
  Command.withDescription(
    "Release a version that has passed review on both stores, and refuse while either hasn't",
  ),
);
