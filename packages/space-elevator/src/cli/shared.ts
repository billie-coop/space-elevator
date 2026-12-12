import { Effect } from 'effect';
import { StoreConfigError } from '../errors';
import type { FieldChange } from '../ops/push';
import type { GoogleReleaseResult } from '../ops/release';
import type {
  AppleSetResult,
  PlayImagesUploadOutcome,
  PlaySetProgress,
  ScreenshotSetPlan,
} from '../ops/screenshots-upload';

export const hasAppleCreds = (): boolean => Boolean(process.env.APP_STORE_CONNECT_ISSUER_ID);
export const hasGoogleCreds = (): boolean =>
  Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL);

/**
 * Stops a command that has neither store's credentials, before it reads any
 * files. A command run with one store's credentials skips the other store.
 */
export const requireCreds: Effect.Effect<void, StoreConfigError> = Effect.suspend(() =>
  hasAppleCreds() || hasGoogleCreds()
    ? Effect.void
    : Effect.fail(
        new StoreConfigError({
          key: 'credentials',
          message:
            'Store credentials are missing. Set APP_STORE_CONNECT_ISSUER_ID, APP_STORE_CONNECT_KEY_ID and ' +
            'APP_STORE_CONNECT_PRIVATE_KEY for the App Store, or GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL and ' +
            'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY for Google Play.',
        }),
      ),
);

/** Print a failure readably and set a non-zero exit code, in place of a raw cause dump. */
export const reportFailure = <R>(
  program: Effect.Effect<void, unknown, R>,
): Effect.Effect<void, never, R> =>
  program.pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error('❌ failed:');
        const e = error as {
          _tag?: string;
          store?: string;
          status?: number | string;
          url?: string;
          body?: string;
          message?: string;
        };
        if (e?._tag) {
          const status = typeof e.status === 'number' ? ` (HTTP ${e.status})` : '';
          console.error(`  ${e._tag}${e.store ? ` [${e.store}]` : ''}${status}`);
          if (e.url) console.error(`  url:  ${e.url}`);
          if (e.message) console.error(`  msg:  ${e.message}`);
          if (e.body) console.error(`  body: ${e.body}`);
        } else {
          console.error(error);
        }
        process.exitCode = 1;
      }),
    ),
  );

/** A number with a fixed count of decimals, for ratings. */
export const fixed = (value: number, digits: number): string => value.toFixed(digits);

export const trim = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * A one-line preview of a change. Long copy is truncated hard — a 4,000-char
 * description would bury every other change in the plan.
 */
export const showChange = (c: FieldChange): string => {
  const from = c.from === undefined ? '∅' : `"${trim(c.from.replace(/\n/g, '⏎'), 60)}"`;
  const to = c.to === undefined ? '∅' : `"${trim((c.to ?? '').replace(/\n/g, '⏎'), 60)}"`;
  return `   ~ ${c.path}\n       ${from}\n     → ${to}`;
};

/**
 * Gate every write behind an explicit yes. `--yes` covers CI and the agent; a
 * human at a TTY has to type the word, because the alternative to a slip here is
 * live store copy overwritten with no undo.
 */
export const confirmWrite = (args: {
  readonly yes: boolean;
  /** What is about to be written, e.g. "12 change(s)". */
  readonly what: string;
}): Promise<boolean> => {
  if (args.yes) return Promise.resolve(true);
  if (!process.stdin.isTTY) {
    console.log('\n⏭️  not a TTY and --yes not passed — nothing written.');
    return Promise.resolve(false);
  }
  process.stdout.write(`\nType "push" to deploy ${args.what}: `);
  return new Promise((resolve) => {
    process.stdin.setEncoding('utf8');
    process.stdin.once('data', (data) => {
      process.stdin.pause();
      resolve(String(data).trim() === 'push');
    });
  });
};

export const printScreenshotPlan = (plans: ReadonlyArray<ScreenshotSetPlan>): void => {
  if (plans.length === 0) console.log('   — no images found —');
  for (const p of plans) {
    const change = p.remove === 0 && p.add === 0 ? 'reorder' : `−${p.remove} +${p.add}`;
    const status = p.status === 'unchanged' ? '= unchanged' : `↑ ${change} (live: ${p.live})`;
    console.log(
      `   ${p.source.locale} · ${p.source.family.padEnd(16)} ${p.source.files.length} file(s)  ${status}  ${p.source.dir}`,
    );
  }
};

/** Screenshot uploads print a line per set as it finishes; a full run takes minutes. */
export const printAppleSet = (s: AppleSetResult): void => {
  const what = s.skipped
    ? 'unchanged'
    : `−${s.removed} +${s.uploaded}${s.recreated ? ' (set recreated)' : ''}`;
  console.log(`   ${s.locale} ${s.displayType.padEnd(26)} ${what}`);
};

export const printPlaySet = (s: PlaySetProgress): void => {
  const what = s.skipped ? 'unchanged' : `${s.count} staged`;
  console.log(`   ${s.language} ${s.imageType.padEnd(22)} ${what}`);
};

export const printPlayUploadDone = (r: PlayImagesUploadOutcome): void => {
  console.log(
    r.committed ? '   → edit committed' : '   → nothing uploaded (every set already live)',
  );
};

export const printPlayReleaseNotes = (r: GoogleReleaseResult): void => {
  if (r.committed) {
    console.log(
      `\n🤖 Play ${r.track} release: notes set (${r.languages.join(', ')}) on ${r.applied} release(s) & committed`,
    );
    return;
  }
  console.log(
    `\n🤖 Play ${r.track}: nothing committed — ${
      r.languages.length === 0
        ? "no what's-new in stores/android/metadata.json"
        : r.versionCode
          ? `no release with versionCode ${r.versionCode} (has the Android submit landed?)`
          : 'no draft release found (has `eas submit` landed?)'
    }`,
  );
};
