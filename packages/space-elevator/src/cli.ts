#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { Effect, Layer } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import pkg from '../package.json' with { type: 'json' };
import {
  confirmWrite,
  fixed,
  hasAppleCreds,
  hasGoogleCreds,
  printAppleSet,
  printPlayReleaseNotes,
  printPlaySet,
  printPlayUploadDone,
  printScreenshotPlan,
  reportFailure,
  requireCreds,
  showChange,
  trim,
} from './cli/shared';
import { DEFAULT_WAIT_MINUTES, PLATFORMS, shipProgram } from './cli/ship';
import { AscClient } from './clients/AscClient';
import { PlayClient } from './clients/PlayClient';
import type { StoreError } from './errors';
import { StoreManagerLive } from './index';
import {
  getAdcAccessToken,
  getPlayRatings,
  getPlayReviewHistory,
  getStorageToken,
  probeSaBucketAccess,
} from './ops/play-reports';
import { pullWorkspace } from './ops/pull';
import { applyApple, applyPlay, planApple, planPlay, previewOf } from './ops/push';
import {
  previewReleaseApple,
  readExpoAndroidVersionCode,
  readReleaseVersion,
  releaseApple,
  releaseGoogle,
} from './ops/release';
import {
  listAppleReviews,
  listPlayReviews,
  type Review,
  sortNewestFirst,
  summarize,
} from './ops/reviews';
import { inspectAppleScreenshots, inspectPlayImages } from './ops/screenshots-live';
import {
  findEditableVersion,
  planAppleScreenshots,
  planPlayImages,
  resolveSources,
  uploadAppleScreenshots,
  uploadPlayImages,
} from './ops/screenshots-upload';
import { loadStoreWorkspace } from './schema/load';
import type { StoreWorkspace } from './schema/store-config';

/**
 * The `store` command line. Read commands (fetch, reviews, screenshots, stats,
 * doctor) write nothing; `pull` overwrites the app's stores/ metadata.json with
 * the live listings; `push` and `upload` write local copy and images to both
 * stores; `release` stages the next store release up to the submit-for-review
 * gate; `ship` does release, push and upload as one confirmed plan.
 */

const stars = (n: number): string => '★'.repeat(n) + '☆'.repeat(Math.max(0, 5 - n));

type Program = Effect.Effect<void, unknown, AscClient | PlayClient>;

const appDirArg = Argument.String('app-dir').pipe(
  Argument.withDescription('The app folder that holds stores/ (default: the current folder)'),
  Argument.withDefault('.'),
);
const dryRunFlag = Flag.Boolean('dry-run').pipe(
  Flag.withDescription('Show the plan and write nothing'),
  Flag.withDefault(false),
);
const yesFlag = Flag.Boolean('yes').pipe(
  Flag.withDescription('Write without asking (for CI and agents)'),
  Flag.withDefault(false),
);

const fetchProgram = (appDir: string): Program =>
  Effect.gen(function* () {
    const ws = yield* loadStoreWorkspace(appDir);
    console.log(
      `📦 ${appDir}/stores — ios: ${ws.ios ? Object.keys(ws.ios.locales).join(',') : '—'} · ` +
        `android: ${ws.android ? Object.keys(ws.android.locales).join(',') : '—'}`,
    );
    if (hasAppleCreds()) {
      const apps = yield* (yield* AscClient).listApps;
      console.log(
        `✅ Apple: ${apps.length} app(s)`,
        apps.map((a) => a.attributes.bundleId),
      );
    } else console.log('⏭️  Apple creds absent');
    if (hasGoogleCreds() && ws.android?.packageName) {
      const l = yield* (yield* PlayClient).getListings(ws.android.packageName);
      console.log(
        `✅ Play: ${l.length} listing(s)`,
        l.map((x) => x.language),
      );
    } else console.log('⏭️  Play creds/package absent');
  });

const pullProgram = (appDir: string): Program =>
  Effect.gen(function* () {
    console.log(`⬇️  Pulling live store metadata into ${appDir}/stores …`);
    const apple = hasAppleCreds();
    const android = hasGoogleCreds();
    if (!apple) console.log('⏭️  Apple creds absent — skipping');
    if (!android) console.log('⏭️  Play creds absent — skipping');
    const result = yield* pullWorkspace(appDir, { apple, android });
    if (result.ios) console.log(`✅ ios:     ${Object.keys(result.ios.locales).join(', ')}`);
    if (result.android)
      console.log(`✅ android: ${Object.keys(result.android.locales).join(', ')}`);
    console.log('→ done. `git diff` to see live vs local.');
  });

const pushProgram = (args: {
  readonly appDir: string;
  readonly dryRun: boolean;
  readonly yes: boolean;
}): Program =>
  Effect.gen(function* () {
    const { appDir } = args;
    const ws = yield* loadStoreWorkspace(appDir);
    console.log(`\n========== STORE PUSH — ${appDir}/stores ==========`);

    const apple = hasAppleCreds() && ws.ios ? yield* planApple(ws.ios) : undefined;
    const play = hasGoogleCreds() && ws.android ? yield* planPlay(ws.android) : undefined;

    if (apple) {
      console.log(`\n🍎 App Store version ${apple.versionString} (editable)`);
      if (apple.changes.length === 0) console.log('   — already up to date —');
      for (const c of apple.changes) console.log(showChange(c));
      const { newLocales } = previewOf(apple);
      if (newLocales.length) console.log(`   + new locale(s): ${newLocales.join(', ')}`);
    } else console.log('\n🍎 Apple: ⏭️  creds/ios config absent');

    if (play) {
      console.log('\n🤖 Play');
      if (play.changes.length === 0) console.log('   — already up to date —');
      for (const c of play.changes) console.log(showChange(c));
    } else console.log('\n🤖 Play: ⏭️  creds/android config absent');

    const total = (apple?.changes.length ?? 0) + (play?.changes.length ?? 0);
    if (total === 0) {
      console.log('\n✅ nothing to push — local matches live.');
      return;
    }
    if (args.dryRun) {
      console.log(`\n${total} change(s). --dry-run — nothing written.`);
      return;
    }

    const confirmed = yield* Effect.promise(() =>
      confirmWrite({ yes: args.yes, what: `${total} change(s)` }),
    );
    if (!confirmed) {
      console.log('aborted — nothing written.');
      return;
    }

    if (apple) {
      const r = yield* applyApple(apple);
      console.log(
        `\n🍎 pushed ${[...r.locales, ...r.fields].join(', ')} → version ${r.versionString}`,
      );
      for (const c of r.created) console.log(`   created ${c.resource} ${c.locale} (${c.id})`);
      console.log('   → next (manual): ASC → Submit for Review');
    }
    if (play) {
      const r = yield* applyPlay(play);
      if (r.committed)
        console.log(
          `\n🤖 pushed ${r.languages.join(', ')}${r.detailsWritten ? ' + contact details' : ''} — edit committed`,
        );
      else console.log('\n🤖 Play: nothing changed — no edit opened');
    }
    console.log('\n→ run `space-elevator pull` to confirm the round-trip.');
  });

const reviewsProgram = (appDir: string): Program =>
  Effect.gen(function* () {
    const ws = yield* loadStoreWorkspace(appDir);
    const apple = hasAppleCreds() && ws.ios?.appId ? yield* listAppleReviews(ws.ios.appId) : [];
    const google =
      hasGoogleCreds() && ws.android?.packageName
        ? yield* listPlayReviews(ws.android.packageName)
        : [];
    const all = sortNewestFirst([...apple, ...google]);
    const s = summarize(all);
    console.log(
      `\n${all.length} review(s) · avg ${fixed(s.average, 2)}★ · ` +
        `5:${s.byStar[5]} 4:${s.byStar[4]} 3:${s.byStar[3]} 2:${s.byStar[2]} 1:${s.byStar[1]} · ` +
        `⚠️ ${s.unansweredNegative} unanswered ≤2★`,
    );
    console.log(
      `(Apple ${apple.length} · Play ${google.length} — Play API only returns last ~7d w/ text)`,
    );
    for (const r of all) {
      const flag = r.rating > 0 && r.rating <= 2 && !r.hasResponse ? ' 🔴 NEEDS REPLY' : '';
      const replied = r.hasResponse ? ' ↩︎ replied' : '';
      console.log(
        `\n${stars(r.rating)} ${r.store === 'apple' ? '' : '▶'} ${
          r.createdAt?.slice(0, 10) ?? '—'
        } · ${r.author ?? 'anon'}${r.territory ? ` (${r.territory})` : ''}${replied}${flag}`,
      );
      if (r.title) console.log(`  ${r.title}`);
      if (r.body) console.log(`  ${trim(r.body, 280)}`);
    }
  });

const screenshotsProgram = (appDir: string): Program =>
  Effect.gen(function* () {
    const ws = yield* loadStoreWorkspace(appDir);
    console.log('\n========== SCREENSHOTS / GRAPHICS (live) ==========');
    if (hasAppleCreds() && ws.ios?.appId) {
      const sets = yield* inspectAppleScreenshots(ws.ios.appId);
      console.log('Apple:');
      if (!sets.length) console.log('   — none —');
      for (const s of sets) console.log(`   ${s.displayType.padEnd(28)} ${s.count}`);
    } else console.log('Apple: ⏭️  creds/appId absent');
    if (hasGoogleCreds() && ws.android?.packageName) {
      const imgs = yield* inspectPlayImages(ws.android.packageName);
      console.log('Play:');
      for (const i of imgs) console.log(`   ${i.type.padEnd(22)} ${i.count}`);
    } else console.log('Play: ⏭️  creds/package absent');
  });

const uploadProgram = (args: {
  readonly appDir: string;
  readonly dryRun: boolean;
  readonly yes: boolean;
}): Program =>
  Effect.gen(function* () {
    const { appDir } = args;
    const ws = yield* loadStoreWorkspace(appDir);
    console.log(`\n========== SCREENSHOT UPLOAD — ${appDir} ==========`);

    const appleVersion = hasAppleCreds() && ws.ios ? yield* findEditableVersion(ws.ios) : undefined;
    const ios =
      ws.ios && appleVersion
        ? yield* planAppleScreenshots({
            versionId: appleVersion.id,
            sources: yield* resolveSources({
              appDir,
              platform: 'ios',
              locales: Object.keys(ws.ios.locales),
              configured: ws.ios.screenshots,
            }),
          })
        : [];
    const android =
      hasGoogleCreds() && ws.android
        ? yield* planPlayImages({
            android: ws.android,
            sources: yield* resolveSources({
              appDir,
              platform: 'android',
              locales: Object.keys(ws.android.locales),
              configured: ws.android.screenshots,
            }),
          })
        : [];

    console.log(`\n🍎 Apple${appleVersion ? ` — version ${appleVersion.versionString}` : ''}`);
    printScreenshotPlan(ios);
    console.log('\n🤖 Play');
    printScreenshotPlan(android);

    const changed = [...ios, ...android].filter((p) => p.status === 'upload');
    if (ios.length + android.length === 0) {
      console.log('\nNothing to upload. Generate assets first, or point `screenshots` at them.');
      return;
    }
    if (changed.length === 0) {
      console.log('\n✅ every set already matches live — nothing to upload.');
      return;
    }
    if (args.dryRun) {
      console.log('\n--dry-run — nothing uploaded.');
      return;
    }

    const files = changed.reduce((n, p) => n + p.source.files.length, 0);
    const confirmed = yield* Effect.promise(() =>
      confirmWrite({ yes: args.yes, what: `${files} file(s)` }),
    );
    if (!confirmed) {
      console.log('aborted — nothing uploaded.');
      return;
    }

    if (ws.ios && appleVersion && ios.length > 0) {
      console.log(`\n🍎 screenshots — version ${appleVersion.versionString}`);
      yield* uploadAppleScreenshots({
        ios: ws.ios,
        sources: ios.map((p) => p.source),
        version: appleVersion,
        onSet: (set) => Effect.sync(() => printAppleSet(set)),
      });
    }
    if (ws.android && android.length > 0) {
      console.log(
        "\n🤖 Play images (don't save anything in Play Console until this commits, or Play discards the edit)",
      );
      printPlayUploadDone(
        yield* uploadPlayImages({
          android: ws.android,
          sources: android.map((p) => p.source),
          onSet: (set) => Effect.sync(() => printPlaySet(set)),
        }),
      );
    }
    console.log('\n→ `space-elevator screenshots` to see what the stores now hold.');
  });

const statsProgram = (appDir: string): Program =>
  Effect.gen(function* () {
    const ws = yield* loadStoreWorkspace(appDir);
    console.log('\n========== STORE STATS ==========');

    const apple = hasAppleCreds() && ws.ios?.appId ? yield* listAppleReviews(ws.ios.appId) : [];
    if (apple.length) {
      const s = summarize(apple);
      console.log(
        `🍎 Apple text reviews (API): ${s.count} · avg ${fixed(s.average, 2)}★ ` +
          `(Apple's API has no all-ratings aggregate — text reviews only)`,
      );
    } else console.log('🍎 Apple: no reviews / creds absent');

    let play: ReadonlyArray<Review> = [];
    const bucket = ws.android?.reportsBucket;
    if (bucket && ws.android?.packageName) {
      const { token, source } = yield* getStorageToken(bucket);
      console.log(
        `   (reports auth: ${source === 'service-account' ? 'service account ✅' : 'gcloud ADC'})`,
      );
      const ratings = yield* getPlayRatings({ bucket, packageName: ws.android.packageName, token });
      if (ratings) {
        console.log(
          `🤖 Play lifetime rating (ALL ratings): ${fixed(ratings.lifetimeAverage, 2)}★ as of ${ratings.asOf}`,
        );
        const ratedDays = ratings.recent.filter((d) => d.daily > 0);
        if (ratedDays.length) {
          console.log(
            `   recent rated days: ${ratedDays.map((d) => `${d.date.slice(5)} ${fixed(d.daily, 1)}★`).join(' · ')}`,
          );
        }
      }
      play = yield* getPlayReviewHistory({ bucket, packageName: ws.android.packageName, token });
      const ps = summarize(play);
      console.log(`🤖 Play text reviews (all-time): ${ps.count} · avg ${fixed(ps.average, 2)}★`);
    } else
      console.log(
        '🤖 Play reports: set android.reportsBucket + run `gcloud auth application-default login`',
      );

    const recent = sortNewestFirst([...apple, ...play]).slice(0, 8);
    console.log('\nMost recent (both stores):');
    for (const r of recent) {
      console.log(
        `  ${stars(r.rating)} ${r.store === 'apple' ? '' : '▶'} ${
          r.createdAt?.slice(0, 10) ?? '—'
        } · ${r.title ?? trim(r.body, 60)}`,
      );
    }
  });

const doctorProgram = (appDir: string): Program =>
  Effect.gen(function* () {
    const ws = yield* loadStoreWorkspace(appDir);
    console.log('\n========== AUTH DOCTOR ==========');
    const bucket = ws.android?.reportsBucket;
    if (!bucket) {
      console.log('no android.reportsBucket configured — nothing to check');
      return;
    }
    const sa = yield* probeSaBucketAccess(bucket);
    const adc = yield* getAdcAccessToken.pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    console.log('Play reports bucket access:');
    console.log(
      `  service account: ${sa ? '✅ WORKING — gcloud ADC no longer needed!' : '❌ 403 (still need gcloud ADC)'}`,
    );
    console.log(
      `  gcloud ADC:      ${adc ? '✅ available' : '❌ run: gcloud auth application-default login'}`,
    );
    if (!sa && adc)
      console.log(
        '→ stats works now via ADC; will auto-switch to the SA the moment it starts working.',
      );
  });

const releaseDryRun = (args: {
  readonly ws: StoreWorkspace;
  readonly versionString: string;
}): Effect.Effect<void, StoreError, AscClient> =>
  Effect.gen(function* () {
    if (hasAppleCreds() && args.ws.ios) {
      const p = yield* previewReleaseApple({
        ios: args.ws.ios,
        versionString: args.versionString,
      });
      console.log(
        `🍎 App Store version ${args.versionString}: ${
          p.renameFrom
            ? `rename from ${p.renameFrom} (${p.existingState})`
            : p.existingState
              ? `reuse (${p.existingState})`
              : 'create'
        }`,
      );
      const valid = p.builds.find((b) => b.processingState === 'VALID');
      const latest = p.builds[0];
      console.log(
        valid
          ? `   build: #${valid.buildNumber ?? valid.id} VALID — will attach`
          : `   build: ${latest ? `#${latest.buildNumber ?? latest.id} ${latest.processingState ?? 'UNKNOWN'}` : 'none uploaded yet'}`,
      );
      console.log(
        p.whatsNewLocales.length
          ? `   what's-new locales: ${p.whatsNewLocales.join(', ')}`
          : "   ⚠️  no what's-new in stores/ios/metadata.json",
      );
    } else console.log('🍎 Apple: ⏭️  creds/ios config absent');

    if (hasGoogleCreds() && args.ws.android) {
      const languages = Object.entries(args.ws.android.locales)
        .filter(([, l]) => l.whatsNew)
        .map(([language]) => language);
      console.log(
        languages.length
          ? `\n🤖 Play internal release notes: ${languages.join(', ')}`
          : "\n🤖 Play: ⚠️  no what's-new in stores/android/metadata.json",
      );
    } else console.log('\n🤖 Play: ⏭️  creds/android config absent');
    console.log('\n--dry-run — nothing written.');
  });

const releaseProgram = (args: { readonly appDir: string; readonly dryRun: boolean }): Program =>
  Effect.gen(function* () {
    const { appDir } = args;
    const ws = yield* loadStoreWorkspace(appDir);
    const versionString = yield* readReleaseVersion({
      appDir,
      ios: ws.ios,
      override: process.env.RELEASE_VERSION,
    });
    console.log(`\n========== STORE RELEASE — v${versionString} ==========`);
    console.log('(stages the release up to the manual submit-for-review gate)\n');
    if (args.dryRun) return yield* releaseDryRun({ ws, versionString });

    if (hasAppleCreds() && ws.ios) {
      const r = yield* releaseApple({ ios: ws.ios, versionString });
      console.log(
        `🍎 App Store version ${r.versionString}: ${
          r.created
            ? 'created'
            : r.renamedFrom
              ? `renamed from ${r.renamedFrom}`
              : 'reused (editable)'
        }`,
      );
      if (r.buildAttached)
        console.log(
          `   build attached: #${r.buildAttached.buildNumber ?? r.buildAttached.id} (VALID)`,
        );
      else if (r.buildPending)
        console.log(
          '   ⏳ build found but still PROCESSING — re-run `space-elevator release` shortly to attach it',
        );
      else console.log('   ⚠️  no build uploaded for this version yet');
      console.log(
        r.whatsNewLocales.length
          ? `   what's-new written: ${r.whatsNewLocales.join(', ')}`
          : "   ⚠️  no what's-new in stores/ios/metadata.json (nothing written)",
      );
      console.log('   → next (manual): ASC → Submit for Review');
    } else console.log('🍎 Apple: ⏭️  creds/ios config absent');

    if (hasGoogleCreds() && ws.android) {
      const versionCode = yield* readExpoAndroidVersionCode(appDir);
      printPlayReleaseNotes(
        yield* releaseGoogle({ android: ws.android, ...(versionCode ? { versionCode } : {}) }),
      );
      console.log(
        '   → next (manual): Play Console → promote internal → production + Submit for Review',
      );
    } else console.log('\n🤖 Play: ⏭️  creds/android config absent');
  });

/** Every command but `doctor` needs at least one store's credentials. */
const guarded = (program: Program): Program =>
  requireCreds.pipe(Effect.andThen(program), reportFailure);

const appDirCommand = (name: string, description: string, run: (appDir: string) => Program) =>
  Command.make(name, { appDir: appDirArg }, ({ appDir }) => guarded(run(appDir))).pipe(
    Command.withDescription(description),
  );

const writeCommand = (
  name: string,
  description: string,
  run: (args: { appDir: string; dryRun: boolean; yes: boolean }) => Program,
) =>
  Command.make(name, { appDir: appDirArg, dryRun: dryRunFlag, yes: yesFlag }, (args) =>
    guarded(run(args)),
  ).pipe(Command.withDescription(description));

const cli = Command.make('space-elevator').pipe(
  Command.withDescription('Keep App Store and Google Play listings in files, and ship releases'),
  Command.withSubcommands([
    appDirCommand('fetch', 'Check the credentials and list what each store has', fetchProgram),
    appDirCommand('pull', 'Overwrite stores/*/metadata.json with the live listings', pullProgram),
    writeCommand('push', 'Write the local listings to both stores, after a diff', pushProgram),
    appDirCommand('reviews', 'Recent reviews from both stores', reviewsProgram),
    appDirCommand('screenshots', 'Count the live screenshots on each store', screenshotsProgram),
    writeCommand('upload', 'Upload the screenshots that differ from live', uploadProgram),
    appDirCommand('stats', 'Ratings and review history', statsProgram),
    Command.make('doctor', { appDir: appDirArg }, ({ appDir }) =>
      reportFailure(doctorProgram(appDir)),
    ).pipe(Command.withDescription('Check access to the Play reports bucket')),
    Command.make('release', { appDir: appDirArg, dryRun: dryRunFlag }, (args) =>
      guarded(releaseProgram(args)),
    ).pipe(
      Command.withDescription(
        "Stage the next release: version, build and What's New, up to Submit for Review",
      ),
    ),
    Command.make(
      'ship',
      {
        appDir: appDirArg,
        dryRun: dryRunFlag,
        yes: yesFlag,
        playListing: Flag.Boolean('play-listing').pipe(
          Flag.withDescription("Push Play's listing (--no-play-listing to skip)"),
          Flag.withDefault(true),
        ),
        screenshots: Flag.Boolean('screenshots').pipe(
          Flag.withDescription('Upload screenshots (--no-screenshots to leave them alone)'),
          Flag.withDefault(true),
        ),
        waitMinutes: Flag.Finite('wait-minutes').pipe(
          Flag.filter(
            (n) => n > 0,
            () => '--wait-minutes needs a positive number of minutes',
          ),
          Flag.withDescription('How long to wait for App Store Connect to process the build'),
          Flag.withDefault(DEFAULT_WAIT_MINUTES),
        ),
        platform: Flag.Literals('platform', PLATFORMS).pipe(
          Flag.withDescription('Ship one store only'),
          Flag.optional,
        ),
      },
      (args) => guarded(shipProgram(args)),
    ).pipe(
      Command.withDescription(
        'Release, push, wait for the build and upload, as one confirmed plan',
      ),
    ),
  ]),
);

cli.pipe(
  Command.run({ version: pkg.version }),
  Effect.provide(Layer.mergeAll(NodeServices.layer, StoreManagerLive)),
  NodeRuntime.runMain,
);
