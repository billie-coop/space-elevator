import { readFile } from 'node:fs/promises';
import { Effect, Option } from 'effect';
import { Argument, Command, Flag } from 'effect/cli';
import type { AscClient } from '../clients/AscClient';
import type { PlayClient } from '../clients/PlayClient';
import { StoreConfigError } from '../errors';
import {
  collectReviews,
  listAppleApps,
  postReviewReply,
  type ReviewReply,
  type ReviewSource,
  type ReviewTarget,
  validateReviewReply,
} from '../ops/review-report';
import { type Review, summarize } from '../ops/reviews';
import { loadStoreWorkspace } from '../schema/load';
import {
  confirmWrite,
  fixed,
  hasAppleCreds,
  hasGoogleCreds,
  reportFailure,
  requireCreds,
  trim,
} from './shared';

type Program = Effect.Effect<void, unknown, AscClient | PlayClient>;

const guarded = (program: Program): Program =>
  requireCreds.pipe(Effect.andThen(program), reportFailure);

const appDirArg = Argument.String('app-dir').pipe(
  Argument.withDescription('The app folder that holds stores/ (default: the current folder)'),
  Argument.withDefault('.'),
);
const jsonFlag = Flag.Boolean('json').pipe(
  Flag.withDescription('Print JSON instead of text'),
  Flag.withDefault(false),
);
const packageFlag = Flag.String('package').pipe(
  Flag.withDescription('The Google Play package name, in place of the app folder'),
  Flag.optional,
);
const positiveWhole = (name: string, description: string) =>
  Flag.Finite(name).pipe(
    Flag.filter(
      (n) => Number.isInteger(n) && n > 0,
      () => `--${name} needs a whole number above 0`,
    ),
    Flag.withDescription(description),
    Flag.optional,
  );

const stars = (n: number): string => '★'.repeat(n) + '☆'.repeat(Math.max(0, 5 - n));

const describeSource = (name: string, source: ReviewSource): string =>
  source.status === 'ok'
    ? `${name} ${source.reviews.length}`
    : source.status === 'skipped'
      ? `${name} skipped (${source.reason})`
      : `${name} failed (${source.error.message})`;

const printReview = (r: Review): void => {
  const flag = r.rating > 0 && r.rating <= 2 && !r.hasResponse ? ' 🔴 NEEDS REPLY' : '';
  const replied = r.hasResponse ? ' ↩︎ replied' : '';
  console.log(
    `\n${stars(r.rating)} ${r.store === 'apple' ? '' : '▶'} ${
      r.createdAt?.slice(0, 10) ?? '—'
    } · ${r.author ?? 'anon'}${r.territory ? ` (${r.territory})` : ''}${replied}${flag}`,
  );
  if (r.title) console.log(`  ${r.title}`);
  if (r.body) console.log(`  ${trim(r.body, 280)}`);
  console.log(`  id: ${r.id}`);
};

export const reviewsCommand = Command.make(
  'reviews',
  {
    appDir: appDirArg,
    json: jsonFlag,
    appleId: Flag.String('apple-id').pipe(
      Flag.withDescription('The App Store Connect app id, in place of the app folder'),
      Flag.optional,
    ),
    packageName: packageFlag,
    reportsBucket: Flag.String('reports-bucket').pipe(
      Flag.withDescription('The Google Play reports bucket (default: reportsBucket in the app)'),
      Flag.optional,
    ),
    historyMonths: positiveWhole(
      'history-months',
      "Also read this many months of Google Play's report files, which hold reviews the API no longer returns",
    ),
    limit: positiveWhole('limit', 'At most this many reviews from each store API'),
  },
  (args) =>
    guarded(
      Effect.gen(function* () {
        const fromFlags = Option.isSome(args.appleId) || Option.isSome(args.packageName);
        const ws = fromFlags ? undefined : yield* loadStoreWorkspace(args.appDir);
        const target: ReviewTarget = fromFlags
          ? {
              ...Option.match(args.appleId, {
                onNone: () => ({}),
                onSome: (appleId) => ({ appleId }),
              }),
              ...Option.match(args.packageName, {
                onNone: () => ({}),
                onSome: (packageName) => ({ packageName }),
              }),
            }
          : {
              ...(ws?.ios?.appId ? { appleId: ws.ios.appId } : {}),
              ...(ws?.android?.packageName ? { packageName: ws.android.packageName } : {}),
              ...(ws?.android?.reportsBucket ? { reportsBucket: ws.android.reportsBucket } : {}),
            };
        const bucket = Option.getOrUndefined(args.reportsBucket);
        const limit = Option.getOrUndefined(args.limit);
        const historyMonths = Option.getOrUndefined(args.historyMonths);
        const report = yield* collectReviews(
          bucket ? { ...target, reportsBucket: bucket } : target,
          {
            credentials: { apple: hasAppleCreds(), google: hasGoogleCreds() },
            ...(limit ? { appleLimit: limit, playLimit: limit } : {}),
            ...(historyMonths ? { historyMonths } : {}),
          },
        );

        if (args.json) {
          console.log(JSON.stringify(report, null, 2));
          return;
        }
        const failed = [report.apple, report.play, report.playHistory].some(
          (s) => s.status === 'failed',
        );
        const s = summarize(report.reviews);
        console.log(
          `\n${report.reviews.length} review(s) · avg ${fixed(s.average, 2)}★ · ` +
            `5:${s.byStar[5]} 4:${s.byStar[4]} 3:${s.byStar[3]} 2:${s.byStar[2]} 1:${s.byStar[1]} · ` +
            `⚠️ ${s.unansweredNegative} unanswered ≤2★`,
        );
        console.log(
          `(${describeSource('Apple', report.apple)} · ${describeSource('Play', report.play)} · ` +
            `${describeSource('Play reports', report.playHistory)})`,
        );
        if (report.play.status === 'ok' && report.playHistory.status === 'skipped') {
          console.log("(Play's API returns only about the last week: --history-months reads more)");
        }
        for (const r of report.reviews) printReview(r);
        if (failed) process.exitCode = 1;
      }),
    ),
).pipe(
  Command.withDescription(
    'Recent reviews from both stores, with ids for replying (--json for scripts)',
  ),
);

export const appsCommand = Command.make('apps', { json: jsonFlag }, ({ json }) =>
  guarded(
    Effect.gen(function* () {
      if (!hasAppleCreds()) {
        return yield* new StoreConfigError({
          key: 'APP_STORE_CONNECT_*',
          message: 'apps lists App Store Connect apps, so it needs the App Store Connect key',
        });
      }
      const apps = yield* listAppleApps;
      if (json) {
        console.log(JSON.stringify(apps, null, 2));
        return;
      }
      for (const app of apps) {
        console.log(`${app.appleId.padEnd(12)} ${app.bundleId.padEnd(40)} ${app.name}`);
      }
    }),
  ),
).pipe(Command.withDescription('List the apps on App Store Connect, with their app ids'));

export const replyCommand = Command.make(
  'reply',
  {
    appDir: appDirArg,
    store: Flag.Literals('store', ['apple', 'google']).pipe(
      Flag.withDescription('The store the review is on'),
    ),
    review: Flag.String('review').pipe(Flag.withDescription('The review id, from `reviews`')),
    text: Flag.String('text').pipe(Flag.withDescription('The reply'), Flag.optional),
    file: Flag.String('file').pipe(
      Flag.withDescription('A file that holds the reply, in place of --text'),
      Flag.optional,
    ),
    packageName: packageFlag,
    dryRun: Flag.Boolean('dry-run').pipe(
      Flag.withDescription('Show the reply and send nothing'),
      Flag.withDefault(false),
    ),
    yes: Flag.Boolean('yes').pipe(
      Flag.withDescription('Send without asking (for CI and agents)'),
      Flag.withDefault(false),
    ),
  },
  (args) =>
    guarded(
      Effect.gen(function* () {
        const text = yield* Option.match(args.text, {
          onSome: (t) => Effect.succeed(t),
          onNone: () =>
            Option.match(args.file, {
              onNone: () =>
                Effect.fail(
                  new StoreConfigError({
                    key: 'text',
                    message: 'pass the reply with --text or --file',
                  }),
                ),
              onSome: (path) =>
                Effect.tryPromise({
                  try: () => readFile(path, 'utf8'),
                  catch: () =>
                    new StoreConfigError({ key: 'file', message: `cannot read ${path}` }),
                }),
            }),
        });
        const packageName =
          args.store === 'apple'
            ? undefined
            : Option.isSome(args.packageName)
              ? args.packageName.value
              : (yield* loadStoreWorkspace(args.appDir)).android?.packageName;
        const reply: ReviewReply = {
          store: args.store,
          reviewId: args.review,
          text: text.trim(),
          ...(packageName ? { packageName } : {}),
        };
        yield* validateReviewReply(reply);

        const where = args.store === 'apple' ? 'App Store' : `Google Play (${packageName})`;
        console.log(
          `\n↩︎ Reply to ${where} review ${reply.reviewId}, ${reply.text.length} characters:`,
        );
        console.log(reply.text.replace(/^/gm, '   '));
        console.log('   Both stores show a reply publicly, under the review.');
        if (args.dryRun) {
          console.log('\n(dry run — nothing sent)');
          return;
        }
        const confirmed = yield* Effect.promise(() =>
          confirmWrite({ yes: args.yes, what: 'this reply' }),
        );
        if (!confirmed) {
          console.log('aborted — nothing sent.');
          return;
        }
        yield* postReviewReply(reply);
        console.log(`✅ posted the reply to ${where} review ${reply.reviewId}`);
      }),
    ),
).pipe(Command.withDescription('Reply to a customer review, after showing the reply'));
