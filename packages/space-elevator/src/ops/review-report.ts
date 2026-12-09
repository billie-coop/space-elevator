import { Effect } from 'effect';
import { AscClient } from '../clients/AscClient';
import { PlayClient } from '../clients/PlayClient';
import { type StoreError, StoreConfigError } from '../errors';
import { getPlayReviewHistory, getStorageToken } from './play-reports';
import {
  listAppleReviews,
  listPlayReviews,
  PLAY_REPLY_MAX_LENGTH,
  type Review,
  sortNewestFirst,
} from './reviews';

/**
 * `space-elevator reviews` and `space-elevator reply`: an app's reviews from
 * every source in one report, and a developer reply to one review. Built for
 * scripts as well as people: `reviews --json` prints a {@link ReviewReport}.
 */

/** Why one source of reviews failed, in a form that survives `JSON.stringify`. */
export interface ReviewSourceError {
  /** The error's tag, such as `StoreApiError` or `StoreConfigError`. */
  readonly tag: string;
  readonly message: string;
  /** The HTTP status, for a store API error. */
  readonly status?: number;
  /** The configuration key that was missing or wrong, for a configuration error. */
  readonly key?: string;
}

/** One source's outcome: its reviews, why it was skipped, or why it failed. */
export type ReviewSource =
  | { readonly status: 'ok'; readonly reviews: ReadonlyArray<Review> }
  | { readonly status: 'skipped'; readonly reason: string }
  | { readonly status: 'failed'; readonly error: ReviewSourceError };

/** An app's reviews from the App Store, Google Play's API and Google Play's report files. */
export interface ReviewReport {
  readonly apple: ReviewSource;
  /** Google Play's API, which returns only reviews from about the last week. */
  readonly play: ReviewSource;
  /** Google Play's monthly report files, which hold every review. */
  readonly playHistory: ReviewSource;
  /** Every review found, newest first, with the two Google Play sources merged. */
  readonly reviews: ReadonlyArray<Review>;
}

/** Which app to read: its App Store Connect app id, its Play package and the Play reports bucket. */
export interface ReviewTarget {
  readonly appleId?: string;
  readonly packageName?: string;
  readonly reportsBucket?: string;
}

export interface ReviewOptions {
  /** Which stores have credentials; a store without them is skipped. */
  readonly credentials: { readonly apple: boolean; readonly google: boolean };
  /** At most this many App Store reviews (newest first). */
  readonly appleLimit?: number;
  /** At most this many reviews from Google Play's API. */
  readonly playLimit?: number;
  /** Read this many of the newest monthly report files. No report files are read when omitted. */
  readonly historyMonths?: number;
}

/** A readable, serializable description of any error a review source can hit. */
export const describeSourceError = (error: unknown): ReviewSourceError => {
  const e = error as {
    _tag?: string;
    message?: string;
    status?: number;
    body?: string;
    key?: string;
  };
  const tag = e?._tag ?? 'Error';
  if (tag === 'StoreApiError') {
    const body = (e.body ?? '').slice(0, 300);
    return {
      tag,
      status: e.status,
      message: `HTTP ${e.status}${body ? `: ${body}` : ''}`,
    };
  }
  return {
    tag,
    message: e?.message ?? String(error),
    ...(e?.key ? { key: e.key } : {}),
  };
};

const settle = <E, R>(
  effect: Effect.Effect<ReadonlyArray<Review>, E, R>,
): Effect.Effect<ReviewSource, never, R> =>
  effect.pipe(
    Effect.map((reviews): ReviewSource => ({ status: 'ok', reviews })),
    Effect.catch((error) =>
      Effect.succeed<ReviewSource>({ status: 'failed', error: describeSourceError(error) }),
    ),
  );

const skipped = (reason: string): Effect.Effect<ReviewSource> =>
  Effect.succeed({ status: 'skipped', reason });

/**
 * Google Play's API and report files list some of the same reviews. Keep one
 * of each, the API's where both have it, and mark it replied if either says so.
 */
export const mergePlayReviews = (
  api: ReadonlyArray<Review>,
  history: ReadonlyArray<Review>,
): ReadonlyArray<Review> => {
  const byId = new Map<string, Review>();
  for (const review of [...api, ...history]) {
    const existing = byId.get(review.id);
    if (!existing) byId.set(review.id, review);
    else if (review.hasResponse && !existing.hasResponse) {
      byId.set(review.id, { ...existing, hasResponse: true });
    }
  }
  return [...byId.values()];
};

const reviewsOf = (source: ReviewSource): ReadonlyArray<Review> =>
  source.status === 'ok' ? source.reviews : [];

/**
 * Read an app's reviews from every source it can. A source that fails is
 * reported in the result, so one store's outage doesn't hide the other's
 * reviews.
 */
export const collectReviews = (
  target: ReviewTarget,
  options: ReviewOptions,
): Effect.Effect<ReviewReport, never, AscClient | PlayClient> =>
  Effect.gen(function* () {
    const apple = !target.appleId
      ? yield* skipped('no App Store Connect app id')
      : !options.credentials.apple
        ? yield* skipped('no App Store Connect credentials')
        : yield* settle(listAppleReviews(target.appleId, options.appleLimit));

    const play = !target.packageName
      ? yield* skipped('no Google Play package name')
      : !options.credentials.google
        ? yield* skipped('no Google Play credentials')
        : yield* settle(listPlayReviews(target.packageName, options.playLimit));

    const { packageName, reportsBucket: bucket } = target;
    const playHistory =
      options.historyMonths === undefined
        ? yield* skipped('report files not requested')
        : !packageName
          ? yield* skipped('no Google Play package name')
          : !bucket
            ? yield* skipped('no Google Play reports bucket')
            : yield* settle(
                getStorageToken(bucket).pipe(
                  Effect.flatMap(({ token }) =>
                    getPlayReviewHistory({
                      bucket,
                      packageName,
                      token,
                      lastFiles: options.historyMonths,
                    }),
                  ),
                ),
              );

    const reviews = sortNewestFirst([
      ...reviewsOf(apple),
      ...mergePlayReviews(reviewsOf(play), reviewsOf(playHistory)),
    ]);
    return { apple, play, playHistory, reviews };
  });

/** An app on App Store Connect. */
export interface AppleAppSummary {
  /** The App Store Connect app id, which `reviews --apple-id` takes. */
  readonly appleId: string;
  readonly bundleId: string;
  readonly name: string;
}

/** Every app the App Store Connect key can see. */
export const listAppleApps: Effect.Effect<
  ReadonlyArray<AppleAppSummary>,
  StoreError,
  AscClient
> = Effect.gen(function* () {
  const apps = yield* (yield* AscClient).listApps;
  return apps.flatMap((app): Array<AppleAppSummary> => {
    const bundleId = app.attributes.bundleId;
    return bundleId ? [{ appleId: app.id, bundleId, name: app.attributes.name ?? bundleId }] : [];
  });
});

/** A developer reply to one customer review. */
export interface ReviewReply {
  readonly store: 'apple' | 'google';
  readonly reviewId: string;
  readonly text: string;
  /** The Play package; needed for a Google Play reply. */
  readonly packageName?: string;
}

/** Check a reply before anything is sent: not empty, and within Google Play's length. */
export const validateReviewReply = (reply: ReviewReply): Effect.Effect<void, StoreConfigError> => {
  if (!reply.text.trim()) {
    return Effect.fail(new StoreConfigError({ key: 'text', message: 'the reply is empty' }));
  }
  if (reply.store === 'google' && !reply.packageName) {
    return Effect.fail(
      new StoreConfigError({
        key: 'package',
        message: 'a Google Play reply needs the package name',
      }),
    );
  }
  if (reply.store === 'google' && reply.text.length > PLAY_REPLY_MAX_LENGTH) {
    return Effect.fail(
      new StoreConfigError({
        key: 'text',
        message: `the reply is ${reply.text.length} characters; Google Play takes at most ${PLAY_REPLY_MAX_LENGTH}`,
      }),
    );
  }
  return Effect.void;
};

/**
 * Post a developer reply. Both stores show it publicly under the review.
 */
export const postReviewReply = (
  reply: ReviewReply,
): Effect.Effect<void, StoreError, AscClient | PlayClient> =>
  Effect.gen(function* () {
    yield* validateReviewReply(reply);
    if (reply.store === 'apple') {
      return yield* (yield* AscClient).respondToReview({
        reviewId: reply.reviewId,
        body: reply.text,
      });
    }
    const { packageName } = reply;
    if (!packageName) return; // validateReviewReply already failed on this
    yield* (yield* PlayClient).replyToReview({
      packageName,
      reviewId: reply.reviewId,
      text: reply.text,
    });
  });
