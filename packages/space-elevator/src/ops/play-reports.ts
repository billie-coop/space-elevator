import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Clock, Effect, Redacted } from 'effect';
import { GOOGLE_TOKEN_URI, signGoogleJwt } from '../auth/google-jwt';
import { loadGoogleCredentials, normalizePem } from '../config';
import { StoreConfigError } from '../errors';
import type { Review } from './reviews';

const STORAGE_SCOPE = 'https://www.googleapis.com/auth/devstorage.read_only';

/**
 * Reads Google Play's bulk-report CSVs from the developer account's Cloud
 * Storage bucket (`gs://pubsite_prod_<id>`). This is the *only* way to get
 * all-time ratings + full review history — the reviews API is capped to the
 * last ~7 days. The reports bucket is a Google-owned bucket that a hand-made
 * service account can't reach, so we authenticate with the user's Application
 * Default Credentials (`gcloud auth application-default login`).
 */

const execFileP = promisify(execFile);
const GCLOUD_CANDIDATES = ['gcloud', '/opt/homebrew/bin/gcloud', '/usr/local/bin/gcloud'];

/** Get a short-lived access token from the user's ADC via gcloud. */
export const getAdcAccessToken: Effect.Effect<string, StoreConfigError> = Effect.tryPromise({
  try: async () => {
    let lastErr: unknown;
    for (const bin of GCLOUD_CANDIDATES) {
      try {
        const { stdout } = await execFileP(bin, [
          'auth',
          'application-default',
          'print-access-token',
        ]);
        const token = stdout.trim();
        if (token) return token;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr ?? new Error('gcloud not found');
  },
  catch: (cause) =>
    new StoreConfigError({
      key: 'gcloud-adc',
      message: `could not get a Cloud Storage token — run \`gcloud auth application-default login\` (${
        cause instanceof Error ? cause.message : String(cause)
      })`,
    }),
});

const STORAGE = 'https://storage.googleapis.com/storage/v1/b';

const listObjects = (args: {
  readonly bucket: string;
  readonly prefix: string;
  readonly token: string;
}): Effect.Effect<ReadonlyArray<string>, StoreConfigError> =>
  Effect.tryPromise({
    try: async () => {
      const url = `${STORAGE}/${args.bucket}/o?prefix=${encodeURIComponent(args.prefix)}&maxResults=5000`;
      const res = await fetch(url, { headers: { authorization: `Bearer ${args.token}` } });
      const json = (await res.json()) as {
        items?: Array<{ name: string }>;
        error?: { message: string };
      };
      if (json.error) throw new Error(json.error.message);
      return (json.items ?? []).map((o) => o.name);
    },
    catch: (cause) =>
      new StoreConfigError({
        key: args.bucket,
        message: `could not list ${args.prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

const getObjectText = (args: {
  readonly bucket: string;
  readonly name: string;
  readonly token: string;
}): Effect.Effect<string, StoreConfigError> =>
  Effect.tryPromise({
    try: async () => {
      const url = `${STORAGE}/${args.bucket}/o/${encodeURIComponent(args.name)}?alt=media`;
      const res = await fetch(url, { headers: { authorization: `Bearer ${args.token}` } });
      const buf = Buffer.from(await res.arrayBuffer());
      // Play report CSVs are UTF-16LE with a BOM.
      return buf.toString('utf16le').replace(/^﻿/, '');
    },
    catch: (cause) =>
      new StoreConfigError({
        key: args.name,
        message: `could not download ${args.name}: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

/** Mint a Cloud Storage token from the service account (storage scope). */
const serviceAccountStorageToken = (): Effect.Effect<string, StoreConfigError> =>
  Effect.gen(function* () {
    const creds = yield* loadGoogleCredentials;
    const nowMs = yield* Clock.currentTimeMillis;
    const assertion = signGoogleJwt({
      clientEmail: creds.clientEmail,
      privateKeyPem: normalizePem(Redacted.value(creds.privateKey)),
      issuedAt: Math.floor(nowMs / 1000),
      scope: STORAGE_SCOPE,
    });
    return yield* Effect.tryPromise({
      try: async () => {
        const res = await fetch(GOOGLE_TOKEN_URI, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
          }).toString(),
        });
        const j = (await res.json()) as { access_token?: string };
        if (!j.access_token) throw new Error('no access_token');
        return j.access_token;
      },
      catch: (cause) =>
        new StoreConfigError({ key: 'sa-storage', message: `SA storage token: ${String(cause)}` }),
    });
  });

const canListBucket = (bucket: string, token: string): Effect.Effect<boolean, never> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch(`${STORAGE}/${bucket}/o?maxResults=1`, {
        headers: { authorization: `Bearer ${token}` },
      });
      return res.ok;
    },
    catch: () => new StoreConfigError({ key: bucket, message: 'probe failed' }),
  }).pipe(Effect.orElseSucceed(() => false));

/** Does the service account itself have read access to the reports bucket? */
export const probeSaBucketAccess = (bucket: string): Effect.Effect<boolean, never> =>
  serviceAccountStorageToken().pipe(
    Effect.flatMap((token) => canListBucket(bucket, token)),
    Effect.orElseSucceed(() => false),
  );

export type TokenSource = 'service-account' | 'adc';

/**
 * Token for the reports bucket, **preferring the service account** so the
 * moment its permission propagates we use one credential — falling back to the
 * user's gcloud ADC until then. Either way the caller doesn't have to care.
 */
export const getStorageToken = (
  bucket: string,
): Effect.Effect<{ readonly token: string; readonly source: TokenSource }, StoreConfigError> =>
  serviceAccountStorageToken().pipe(
    Effect.flatMap((token) =>
      canListBucket(bucket, token).pipe(
        Effect.flatMap((ok) =>
          ok
            ? Effect.succeed({ token, source: 'service-account' as const })
            : Effect.fail(new StoreConfigError({ key: bucket, message: 'SA lacks bucket access' })),
        ),
      ),
    ),
    Effect.catch(() =>
      getAdcAccessToken.pipe(Effect.map((token) => ({ token, source: 'adc' as const }))),
    ),
  );

/** Minimal RFC4180 CSV parser (handles quoted commas/newlines). */
const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((x) => x !== '')) rows.push(row);
  }
  return rows;
};

const col = (header: ReadonlyArray<string>, re: RegExp): number =>
  header.findIndex((h) => re.test(h));

export interface PlayRatings {
  readonly lifetimeAverage: number;
  readonly asOf: string;
  readonly recent: ReadonlyArray<{ readonly date: string; readonly daily: number }>;
}

/** Lifetime average rating (all ratings, incl. no-text) + recent daily trend. */
export const getPlayRatings = (args: {
  readonly bucket: string;
  readonly packageName: string;
  readonly token: string;
}): Effect.Effect<PlayRatings | undefined, StoreConfigError> =>
  Effect.gen(function* () {
    const names = yield* listObjects({
      bucket: args.bucket,
      prefix: 'stats/ratings/',
      token: args.token,
    });
    const overviews = names
      .filter((n) => n.includes(args.packageName) && n.includes('overview'))
      .sort();
    const latest = overviews[overviews.length - 1];
    if (!latest) return undefined;

    const rows = parseCsv(
      yield* getObjectText({ bucket: args.bucket, name: latest, token: args.token }),
    );
    const header = rows[0] ?? [];
    const di = col(header, /^date/i);
    const totalI = col(header, /total average rating/i);
    const dailyI = col(header, /daily average rating/i);
    const body = rows.slice(1).filter((r) => r[totalI]);
    const last = body[body.length - 1];
    if (!last) return undefined;

    return {
      lifetimeAverage: Number(last[totalI]),
      asOf: last[di] ?? '',
      recent: body.slice(-7).map((r) => ({ date: r[di] ?? '', daily: Number(r[dailyI]) })),
    };
  });

/** The `reviewid` of a Play Console review link, when the report has one (it is often empty). */
const reviewIdFromLink = (link: string | undefined) => {
  const match = link?.match(/[?&]reviewid=([^&]+)/i);
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
};

/** Every Play review with text, all-time (across monthly report files). */
export const getPlayReviewHistory = (args: {
  readonly bucket: string;
  readonly packageName: string;
  readonly token: string;
  /** Only the newest monthly files; every file when omitted. */
  readonly lastFiles?: number;
}): Effect.Effect<ReadonlyArray<Review>, StoreConfigError> =>
  Effect.gen(function* () {
    const names = yield* listObjects({
      bucket: args.bucket,
      prefix: 'reviews/',
      token: args.token,
    });
    const all = names.filter((n) => n.includes(args.packageName)).sort();
    const files = args.lastFiles ? all.slice(-args.lastFiles) : all;

    const out: Array<Review> = [];
    for (const file of files) {
      const rows = parseCsv(
        yield* getObjectText({ bucket: args.bucket, name: file, token: args.token }),
      );
      const header = rows[0] ?? [];
      const si = col(header, /star rating/i);
      const ti = col(header, /review title/i);
      const bi = col(header, /review text/i);
      const di = col(header, /review submit date/i);
      const mi = col(header, /review submit millis/i);
      const vi = col(header, /app version name/i);
      const li = col(header, /reviewer language/i);
      const ri = col(header, /developer reply text/i);
      const idi = col(header, /review link/i);
      for (const r of rows.slice(1)) {
        const rating = Number(r[si]);
        if (!(rating >= 1 && rating <= 5)) continue;
        out.push({
          store: 'google',
          id: reviewIdFromLink(r[idi]) ?? `${args.packageName}:${r[mi] || r[di] || out.length}`,
          rating,
          title: r[ti]?.trim() || undefined,
          body: r[bi] ?? '',
          territory: r[li] ?? undefined,
          createdAt: r[di] ? r[di].replace(' ', 'T') : undefined,
          appVersion: r[vi]?.trim() || undefined,
          hasResponse: Boolean(r[ri]?.trim()),
        });
      }
    }
    return out;
  });
