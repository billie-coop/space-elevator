import { Duration, Effect, Option } from 'effect';
import type { AscBuild, AscClient } from '../clients/AscClient';
import type { PlayClient } from '../clients/PlayClient';
import { readExpoAndroidVersionCode, readReleaseVersion } from '../ops/release';
import type { ScreenshotSetPlan } from '../ops/screenshots-upload';
import { planShip, runShip, type ShipEvent, type ShipPlan } from '../ops/ship';
import { loadStoreWorkspace } from '../schema/load';
import {
  confirmWrite,
  hasAppleCreds,
  hasGoogleCreds,
  printAppleSet,
  printPlayReleaseNotes,
  printPlaySet,
  printPlayUploadDone,
  printScreenshotPlan,
  showChange,
} from './shared';

export const DEFAULT_WAIT_MINUTES = 45;
const POLL_INTERVAL = Duration.seconds(30);
export const PLATFORMS = ['ios', 'android'] as const;
type Platform = (typeof PLATFORMS)[number];

const describeBuild = (b: AscBuild): string =>
  `#${b.buildNumber ?? b.id} ${b.processingState ?? 'UNKNOWN'}`;

const printScreenshots = (plans: ReadonlyArray<ScreenshotSetPlan> | undefined): void => {
  if (!plans) {
    console.log('   screenshots: ⏭️  skipped (--no-screenshots)');
    return;
  }
  console.log('   screenshots:');
  printScreenshotPlan(plans);
};

const printPlan = (args: {
  readonly plan: ShipPlan;
  readonly waitMinutes: number;
  readonly platform?: Platform;
  readonly playVersionCode?: string;
}): void => {
  const { apple, play, versionString } = args.plan;

  if (apple) {
    console.log(
      `\n🍎 App Store version ${versionString}: ${
        apple.version
          ? apple.version.renameFrom
            ? `rename from ${apple.version.renameFrom} (${apple.version.state})`
            : `reuse (${apple.version.state})`
          : 'create'
      }`,
    );
    console.log(
      apple.version ? '   listing:' : '   listing (vs the live version, which Apple copies in):',
    );
    if (apple.listing.changes.length === 0) console.log('   — already up to date —');
    for (const c of apple.listing.changes) console.log(showChange(c));
    if (apple.listing.newLocales.length) {
      console.log(`   + new locale(s): ${apple.listing.newLocales.join(', ')}`);
    }
    console.log(
      apple.whatsNewLocales.length
        ? `   what's-new locales: ${apple.whatsNewLocales.join(', ')}`
        : "   ⚠️  no what's-new in stores/ios/metadata.json",
    );
    const latest = apple.builds[0];
    const valid = apple.builds.find((b) => b.processingState === 'VALID');
    console.log(
      valid
        ? `   build: ${describeBuild(valid)} — ${valid.id === apple.attachedBuildId ? 'attached' : 'will attach'}`
        : `   build: ${latest ? describeBuild(latest) : 'none uploaded yet'} — will wait up to ${args.waitMinutes} min for VALID, then attach`,
    );
    printScreenshots(apple.screenshots);
  } else if (args.platform === 'android')
    console.log('\n🍎 Apple: ⏭️  skipped (--platform=android)');
  else console.log('\n🍎 Apple: ⏭️  creds/ios config absent');

  if (play) {
    console.log('\n🤖 Play');
    if (!play.push) console.log('   listing: ⏭️  skipped (--no-play-listing)');
    else {
      console.log('   listing (live as soon as committed):');
      if (play.push.changes.length === 0) console.log('   — already up to date —');
      for (const c of play.push.changes) console.log(showChange(c));
    }
    console.log(
      play.releaseNoteLanguages.length
        ? `   release notes → internal release ${args.playVersionCode ? `with versionCode ${args.playVersionCode}` : '(draft)'}: ${play.releaseNoteLanguages.join(', ')}`
        : "   ⚠️  no what's-new in stores/android/metadata.json",
    );
    printScreenshots(play.screenshots);
  } else if (args.platform === 'ios') console.log('\n🤖 Play: ⏭️  skipped (--platform=ios)');
  else console.log('\n🤖 Play: ⏭️  creds/android config absent');
};

const printEvent = (event: ShipEvent): Effect.Effect<void> =>
  Effect.sync(() => {
    switch (event._tag) {
      case 'AppleVersion':
        console.log(
          `\n🍎 App Store version ${event.versionString}: ${
            event.created
              ? 'created'
              : event.renamedFrom
                ? `renamed from ${event.renamedFrom}`
                : 'reused (editable)'
          }`,
        );
        return;
      case 'AppleListing':
        console.log(
          event.result.locales.length || event.result.fields.length
            ? `   listing pushed: ${[...event.result.locales, ...event.result.fields].join(', ')}`
            : '   listing: already up to date',
        );
        for (const c of event.result.created) {
          console.log(`   created ${c.resource} ${c.locale} (${c.id})`);
        }
        return;
      case 'BuildPending': {
        const minutes = Math.floor(Duration.toMinutes(event.poll.elapsed));
        const latest = event.poll.builds[0];
        console.log(
          `   ⏳ ${minutes} min — ${latest ? `build ${describeBuild(latest)}` : 'no build uploaded yet'}`,
        );
        return;
      }
      case 'BuildAttached':
        console.log(`   build attached: ${describeBuild(event.build)}`);
        return;
      case 'PlayListing':
        console.log(
          event.result.committed
            ? `\n🤖 Play listing pushed: ${event.result.languages.join(', ')}${
                event.result.detailsWritten ? ' + contact details' : ''
              }`
            : '\n🤖 Play listing: already up to date',
        );
        return;
      case 'PlayReleaseNotes':
        printPlayReleaseNotes(event.result);
        return;
      case 'AppleScreenshotsStart':
        console.log(`\n🍎 screenshots — version ${event.versionString}`);
        return;
      case 'AppleScreenshotSet':
        printAppleSet(event.set);
        return;
      case 'PlayScreenshotsStart':
        console.log(
          "\n🤖 Play images (don't save anything in Play Console until this commits, or Play discards the edit)",
        );
        return;
      case 'PlayScreenshotSet':
        printPlaySet(event.set);
        return;
      case 'PlayScreenshots':
        printPlayUploadDone(event.result);
        return;
    }
  });

export const shipProgram = (options: {
  readonly appDir: string;
  readonly dryRun: boolean;
  readonly yes: boolean;
  readonly playListing: boolean;
  readonly screenshots: boolean;
  readonly waitMinutes: number;
  /** None ships both stores. */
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
    console.log(`\n========== STORE SHIP — v${versionString} ==========`);
    console.log('(stages the whole release up to the manual submit-for-review gate)');

    const ios = platform !== 'android' && hasAppleCreds() ? ws.ios : undefined;
    const android = platform !== 'ios' && hasGoogleCreds() ? ws.android : undefined;
    const playVersionCode = android ? yield* readExpoAndroidVersionCode(options.appDir) : undefined;
    const plan = yield* planShip({
      appDir: options.appDir,
      versionString,
      ios,
      android,
      playListing: options.playListing,
      screenshots: options.screenshots,
    });
    printPlan({
      plan,
      waitMinutes: options.waitMinutes,
      ...(platform ? { platform } : {}),
      ...(playVersionCode ? { playVersionCode } : {}),
    });

    if (!plan.apple && !plan.play) {
      console.log('\nnothing to ship — no store has both creds and config.');
      return;
    }
    if (options.dryRun) {
      console.log('\n--dry-run — nothing written.');
      return;
    }
    const confirmed = yield* Effect.promise(() =>
      confirmWrite({ yes: options.yes, what: `release ${versionString}` }),
    );
    if (!confirmed) {
      console.log('aborted — nothing written.');
      return;
    }

    yield* runShip({
      plan,
      ios,
      android,
      buildTimeout: Duration.minutes(options.waitMinutes),
      buildPollInterval: POLL_INTERVAL,
      ...(playVersionCode ? { playVersionCode } : {}),
      report: printEvent,
    });

    console.log(`\n✅ ${versionString} staged. Next (manual):`);
    if (plan.apple) console.log('   → App Store Connect → Submit for Review');
    if (plan.play) {
      console.log('   → Play Console → promote internal → production + Submit for Review');
    }
  });
