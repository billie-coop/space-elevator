import { DateTime, Effect, Option } from 'effect';
import { AscClient } from '../clients/AscClient';
import { PlayClient } from '../clients/PlayClient';
import type { StoreError } from '../errors';

/** Google Play refuses a developer reply longer than this. */
export const PLAY_REPLY_MAX_LENGTH = 350;

/** A store-agnostic customer review. */
export interface Review {
  readonly store: 'apple' | 'google';
  readonly id: string;
  readonly rating: number;
  readonly title?: string;
  readonly body: string;
  readonly author?: string;
  readonly territory?: string;
  /** ISO date string when available. */
  readonly createdAt?: string;
  readonly appVersion?: string;
  readonly hasResponse: boolean;
}

export interface ReviewSummary {
  readonly count: number;
  readonly average: number;
  readonly byStar: Record<number, number>;
  /** rating ≤ 2 with no developer response — the reply queue. */
  readonly unansweredNegative: number;
}

const epochSecondsToIso = (seconds: string | null | undefined): string | undefined => {
  if (!seconds) return undefined;
  const n = Number(seconds);
  return Number.isFinite(n) ? DateTime.formatIso(DateTime.makeUnsafe(n * 1000)) : undefined;
};

export const listAppleReviews = (
  appId: string,
  limit?: number,
): Effect.Effect<ReadonlyArray<Review>, StoreError, AscClient> =>
  Effect.gen(function* () {
    const raw = yield* (yield* AscClient).getCustomerReviews(appId, limit);
    return raw.map((r): Review => ({
      store: 'apple',
      id: r.id,
      rating: r.attributes.rating ?? 0,
      title: r.attributes.title ?? undefined,
      body: r.attributes.body ?? '',
      author: r.attributes.reviewerNickname ?? undefined,
      territory: r.attributes.territory ?? undefined,
      createdAt: r.attributes.createdDate ?? undefined,
      hasResponse: Boolean(r.relationships?.response?.data),
    }));
  });

export const listPlayReviews = (
  packageName: string,
  limit?: number,
): Effect.Effect<ReadonlyArray<Review>, StoreError, PlayClient> =>
  Effect.gen(function* () {
    const raw = yield* (yield* PlayClient).getReviews(packageName, limit);
    return raw.map((r): Review => {
      const comment = r.comments?.[0]?.userComment;
      return {
        store: 'google',
        id: r.reviewId,
        rating: comment?.starRating ?? 0,
        body: comment?.text ?? '',
        author: r.authorName ?? undefined,
        territory: comment?.reviewerLanguage ?? undefined,
        createdAt: epochSecondsToIso(comment?.lastModified?.seconds),
        appVersion: comment?.appVersionName ?? undefined,
        hasResponse: Boolean(r.comments?.[0]?.developerComment),
      };
    });
  });

export const summarize = (reviews: ReadonlyArray<Review>): ReviewSummary => {
  const byStar: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let total = 0;
  let unansweredNegative = 0;
  for (const r of reviews) {
    if (r.rating >= 1 && r.rating <= 5) byStar[r.rating] = (byStar[r.rating] ?? 0) + 1;
    total += r.rating;
    if (r.rating > 0 && r.rating <= 2 && !r.hasResponse) unansweredNegative += 1;
  }
  return {
    count: reviews.length,
    average: reviews.length ? total / reviews.length : 0,
    byStar,
    unansweredNegative,
  };
};

const epochMillisOf = (iso: string | undefined): number =>
  iso === undefined
    ? 0
    : Option.match(DateTime.make(iso), { onNone: () => 0, onSome: DateTime.toEpochMillis });

/** Newest first; undated reviews sort last. */
export const sortNewestFirst = (reviews: ReadonlyArray<Review>): ReadonlyArray<Review> =>
  [...reviews].sort((a, b) => {
    const ta = epochMillisOf(a.createdAt);
    const tb = epochMillisOf(b.createdAt);
    return tb - ta;
  });
