import { Context, Effect, Layer, Schema } from 'effect';
import { GoogleAuth } from '../auth/GoogleAuth';
import { StoreApiError, type StoreError } from '../errors';
import { HttpClient } from '../http/HttpClient';
import { decodeJson, expectJson } from '../http/json';

export const PLAY_BASE_URL = 'https://androidpublisher.googleapis.com/androidpublisher/v3';
/** Media uploads sit under a different prefix on the same host. */
export const PLAY_UPLOAD_BASE_URL =
  'https://androidpublisher.googleapis.com/upload/androidpublisher/v3';

const EditResponse = Schema.Struct({ id: Schema.String });

const Listing = Schema.Struct({
  language: Schema.String,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  fullDescription: Schema.optional(Schema.NullOr(Schema.String)),
  shortDescription: Schema.optional(Schema.NullOr(Schema.String)),
  video: Schema.optional(Schema.NullOr(Schema.String)),
});
const ListingsResponse = Schema.Struct({
  listings: Schema.optional(Schema.Array(Listing)),
});
export type PlayListingResource = Schema.Schema.Type<typeof Listing>;

const PlayReview = Schema.Struct({
  reviewId: Schema.String,
  authorName: Schema.optional(Schema.NullOr(Schema.String)),
  comments: Schema.optional(
    Schema.Array(
      Schema.Struct({
        userComment: Schema.optional(
          Schema.Struct({
            text: Schema.optional(Schema.NullOr(Schema.String)),
            starRating: Schema.optional(Schema.NullOr(Schema.Finite)),
            reviewerLanguage: Schema.optional(Schema.NullOr(Schema.String)),
            lastModified: Schema.optional(
              Schema.NullOr(
                Schema.Struct({ seconds: Schema.optional(Schema.NullOr(Schema.String)) }),
              ),
            ),
            appVersionName: Schema.optional(Schema.NullOr(Schema.String)),
          }),
        ),
        developerComment: Schema.optional(Schema.Unknown),
      }),
    ),
  ),
});
const ReviewsResponse = Schema.Struct({ reviews: Schema.optional(Schema.Array(PlayReview)) });
export type PlayReviewResource = Schema.Schema.Type<typeof PlayReview>;

const ReleaseLifecycle = Schema.Struct({
  releaseName: Schema.optional(Schema.NullOr(Schema.String)),
  track: Schema.optional(Schema.NullOr(Schema.String)),
  releaseLifecycleState: Schema.optional(Schema.NullOr(Schema.String)),
  activeArtifacts: Schema.optional(
    Schema.NullOr(
      Schema.Array(Schema.Struct({ versionCode: Schema.optional(Schema.NullOr(Schema.Finite)) })),
    ),
  ),
});
const ReleaseLifecyclesResponse = Schema.Struct({
  releases: Schema.optional(Schema.NullOr(Schema.Array(ReleaseLifecycle))),
});

/**
 * Where a release on a track stands with review and publishing, from Play's
 * `tracks.releases.list`. Unlike an edit's track, this sees review.
 */
export interface PlayReleaseLifecycle {
  readonly name?: string;
  /**
   * RELEASE_LIFECYCLE_STATE_ + DRAFT | NOT_SENT_FOR_REVIEW | IN_REVIEW |
   * APPROVED_NOT_PUBLISHED | NOT_APPROVED | PUBLISHED.
   */
  readonly state: string;
  readonly versionCodes: ReadonlyArray<string>;
}

const TrackReleaseSchema = Schema.Struct({
  name: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  versionCodes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  userFraction: Schema.optional(Schema.NullOr(Schema.Finite)),
  releaseNotes: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Struct({ language: Schema.String, text: Schema.String }))),
  ),
});
const TracksResponse = Schema.Struct({
  tracks: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          track: Schema.String,
          releases: Schema.optional(Schema.NullOr(Schema.Array(TrackReleaseSchema))),
        }),
      ),
    ),
  ),
});

/** A release on a track as an edit sees it (no review state: see {@link PlayReleaseLifecycle}). */
export interface PlayTrackRelease {
  readonly name?: string;
  /** draft | inProgress | halted | completed */
  readonly status?: string;
  readonly versionCodes: ReadonlyArray<string>;
  /** The share of users a staged (inProgress) rollout reaches, 0 to 1. */
  readonly userFraction?: number;
  readonly releaseNotes?: ReadonlyArray<PlayReleaseNote>;
}

export interface PlayTrack {
  readonly track: string;
  readonly releases: ReadonlyArray<PlayTrackRelease>;
}

const Details = Schema.Struct({
  defaultLanguage: Schema.optional(Schema.NullOr(Schema.String)),
  contactEmail: Schema.optional(Schema.NullOr(Schema.String)),
  contactPhone: Schema.optional(Schema.NullOr(Schema.String)),
  contactWebsite: Schema.optional(Schema.NullOr(Schema.String)),
});
export type PlayDetails = Schema.Schema.Type<typeof Details>;

const Image = Schema.Struct({
  id: Schema.optional(Schema.String),
  sha1: Schema.optional(Schema.NullOr(Schema.String)),
  sha256: Schema.optional(Schema.NullOr(Schema.String)),
});
const ImagesResponse = Schema.Struct({ images: Schema.optional(Schema.Array(Image)) });

/** One live image, with the hashes Play computed over the uploaded file (hex). */
export interface PlayImage {
  readonly id?: string;
  readonly sha1?: string;
  readonly sha256?: string;
}

/** The live images of one image type for one language, in display order. */
export interface PlayImageSet {
  readonly language: string;
  readonly imageType: string;
  readonly images: ReadonlyArray<PlayImage>;
}
export const PLAY_IMAGE_TYPES = [
  'phoneScreenshots',
  'sevenInchScreenshots',
  'tenInchScreenshots',
  'tvScreenshots',
  'wearScreenshots',
  'featureGraphic',
  'tvBanner',
  'icon',
] as const;
export interface PlayImageCount {
  readonly type: string;
  readonly count: number;
}

/** Release notes for one language, applied to a track release. */
export interface PlayReleaseNote {
  readonly language: string;
  readonly text: string;
}
/** A Play track release, mutated in place (extra fields preserved for round-trip). */
interface MutableRelease {
  name?: string;
  status?: string;
  versionCodes?: ReadonlyArray<string>;
  releaseNotes?: ReadonlyArray<PlayReleaseNote>;
  readonly [key: string]: unknown;
}
export interface PlayReleaseSummary {
  readonly name?: string;
  readonly status?: string;
  readonly versionCodes?: ReadonlyArray<string>;
}
export interface SetReleaseNotesResult {
  /** How many releases in the track received the notes (0 → nothing committed). */
  readonly applied: number;
  readonly track: string;
  readonly releases: ReadonlyArray<PlayReleaseSummary>;
  readonly committed: boolean;
}

const maxVersionCode = (r: MutableRelease): number =>
  Math.max(0, ...(r.versionCodes ?? []).map(Number).filter((n) => !Number.isNaN(n)));

const summarize = (r: MutableRelease): PlayReleaseSummary => ({
  name: r.name,
  status: r.status,
  versionCodes: r.versionCodes,
});

/**
 * Thin, typed Google Play (Android Publisher v3) client. Reads run inside an
 * edit transaction: insert an edit, read through it, then abandon the edit
 * (deleting it) since nothing is being committed.
 */
export class PlayClient extends Context.Service<
  PlayClient,
  {
    readonly getListings: (
      packageName: string,
    ) => Effect.Effect<ReadonlyArray<PlayListingResource>, StoreError>;
    readonly getReviews: (
      packageName: string,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<PlayReviewResource>, StoreError>;
    /** Post (or replace) the developer reply to a review. Play shows it publicly. */
    readonly replyToReview: (input: {
      readonly packageName: string;
      readonly reviewId: string;
      readonly text: string;
    }) => Effect.Effect<void, StoreError>;
    /**
     * The track's releases with their review and publishing state, newest
     * first as Play lists them (at most 20, obsolete ones left out). Read-only,
     * outside any edit.
     */
    readonly listReleaseLifecycles: (input: {
      readonly packageName: string;
      readonly track: string;
    }) => Effect.Effect<ReadonlyArray<PlayReleaseLifecycle>, StoreError>;
    /** Every track with its releases, read in one abandoned edit. */
    readonly listTracks: (
      packageName: string,
    ) => Effect.Effect<ReadonlyArray<PlayTrack>, StoreError>;
    /**
     * Make `release` the track's only release, in one edit, then commit. On
     * production that sends it to review, with every other pending change;
     * Play cancels a review already running and sends it all again.
     */
    readonly setTrackRelease: (input: {
      readonly packageName: string;
      readonly track: string;
      readonly release: PlayTrackRelease;
    }) => Effect.Effect<void, StoreError>;
    readonly getDetails: (packageName: string) => Effect.Effect<PlayDetails, StoreError>;
    readonly getImages: (
      packageName: string,
      language?: string,
    ) => Effect.Effect<ReadonlyArray<PlayImageCount>, StoreError>;
    /**
     * Read the live images for each (language, image type) pair inside one
     * abandoned edit. A language the listing does not have yet reads as empty.
     */
    readonly listImages: (input: {
      readonly packageName: string;
      readonly sets: ReadonlyArray<{ readonly language: string; readonly imageType: string }>;
    }) => Effect.Effect<ReadonlyArray<PlayImageSet>, StoreError>;
    /**
     * Attach release notes to the draft release on a track (the one `eas submit`
     * created), then commit. Targets `draft` releases; if none, the release with
     * the highest versionCode. Commits nothing (and abandons the edit) when there
     * is no target release or no notes — `applied` reports what happened.
     */
    readonly setTrackReleaseNotes: (input: {
      readonly packageName: string;
      readonly track: string;
      readonly notes: ReadonlyArray<PlayReleaseNote>;
      /** Only the release carrying this versionCode, with no fallback. */
      readonly versionCode?: string;
    }) => Effect.Effect<SetReleaseNotesResult, StoreError>;
    /**
     * Write the listing (and optionally the contact details) for every supplied
     * language inside ONE edit, then commit. Play's listing PUT is an upsert, so
     * a language the store does not have yet is created by the same call.
     *
     * Everything is written before the commit, so a failure part-way leaves the
     * live listing untouched — the abandoned edit takes the partial writes with
     * it. That transaction is the reason this is one client call rather than a
     * loop of them in the op.
     */
    readonly updateListings: (input: {
      readonly packageName: string;
      readonly listings: ReadonlyArray<PlayListingWrite>;
      readonly details?: PlayDetails;
    }) => Effect.Effect<PlayPushResult, StoreError>;
    /**
     * Replace image sets inside ONE edit, then commit. Each entry clears its
     * image type (`deleteall`) before uploading, because Play appends otherwise
     * and a re-run would stack duplicates on top of the old set.
     *
     * Same transaction guarantee as {@link updateListings}: nothing is visible
     * until the commit, so a failure mid-upload leaves the live listing intact.
     */
    readonly uploadImages: (input: {
      readonly packageName: string;
      readonly images: ReadonlyArray<PlayImageUpload>;
      /** Called as each set lands in the edit; nothing is live until the commit. */
      readonly onSet?: (set: PlayImageUploadResult['uploaded'][number]) => Effect.Effect<void>;
    }) => Effect.Effect<PlayImageUploadResult, StoreError>;
  }
>()('space-elevator/PlayClient') {}

/** One image type's full replacement set for one language. */
export interface PlayImageUpload {
  readonly language: string;
  /** A Play image type, e.g. `phoneScreenshots` or `featureGraphic`. */
  readonly imageType: string;
  readonly files: ReadonlyArray<{ readonly fileName: string; readonly bytes: Uint8Array }>;
}

export interface PlayImageUploadResult {
  readonly uploaded: ReadonlyArray<{
    readonly language: string;
    readonly imageType: string;
    readonly count: number;
    readonly cleared: boolean;
  }>;
  readonly committed: boolean;
}

/** One language's listing as written (Play names the language field `language`). */
export interface PlayListingWrite {
  readonly language: string;
  readonly title: string;
  readonly shortDescription: string;
  readonly fullDescription: string;
  readonly video?: string;
}

export interface PlayPushResult {
  readonly languages: ReadonlyArray<string>;
  readonly detailsWritten: boolean;
  readonly committed: boolean;
}

export const PlayClientLive = Layer.effect(
  PlayClient,
  Effect.gen(function* () {
    const http = yield* HttpClient;
    const auth = yield* GoogleAuth;

    const authedRequest = (input: {
      readonly method: string;
      readonly url: string;
      readonly body?: string | Uint8Array;
      /** Overrides the default JSON content type — image uploads send raw bytes. */
      readonly contentType?: string;
    }) =>
      Effect.gen(function* () {
        const bearer = yield* auth.token;
        return yield* http.request({
          method: input.method,
          url: input.url,
          headers: {
            authorization: `Bearer ${bearer}`,
            accept: 'application/json',
            ...(input.body ? { 'content-type': input.contentType ?? 'application/json' } : {}),
          },
          body: input.body,
        });
      });

    const ensureOk = (url: string, res: { readonly status: number; readonly body: string }) =>
      res.status >= 200 && res.status < 300
        ? Effect.void
        : Effect.fail(
            new StoreApiError({ store: 'google', status: res.status, url, body: res.body }),
          );

    return {
      getListings: (packageName: string) =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;

          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });

          const listUrl = `${base}/${edit.id}/listings`;
          const listRes = yield* authedRequest({ method: 'GET', url: listUrl });
          const listings = yield* decodeJson({
            store: 'google',
            url: listUrl,
            res: listRes,
            schema: ListingsResponse,
          });

          // Best-effort cleanup: abandon the read-only edit; ignore failures.
          yield* authedRequest({ method: 'DELETE', url: `${base}/${edit.id}` }).pipe(Effect.ignore);

          return listings.listings ?? [];
        }),

      getReviews: (packageName: string, limit = 100) =>
        Effect.gen(function* () {
          // Reviews are NOT under an edit transaction. Note: Play's API only
          // returns reviews with text from roughly the last week.
          const url = `${PLAY_BASE_URL}/applications/${packageName}/reviews?maxResults=${limit}`;
          const res = yield* authedRequest({ method: 'GET', url });
          const parsed = yield* decodeJson({ store: 'google', url, res, schema: ReviewsResponse });
          return parsed.reviews ?? [];
        }),

      listReleaseLifecycles: ({ packageName, track }) =>
        Effect.gen(function* () {
          const url = `${PLAY_BASE_URL}/applications/${packageName}/tracks/${encodeURIComponent(track)}/releases`;
          const res = yield* authedRequest({ method: 'GET', url });
          const parsed = yield* decodeJson({
            store: 'google',
            url,
            res,
            schema: ReleaseLifecyclesResponse,
          });
          return (parsed.releases ?? []).map((r) => ({
            ...(r.releaseName ? { name: r.releaseName } : {}),
            state: r.releaseLifecycleState ?? 'RELEASE_LIFECYCLE_STATE_UNSPECIFIED',
            versionCodes: (r.activeArtifacts ?? []).flatMap((a) =>
              a.versionCode == null ? [] : [String(a.versionCode)],
            ),
          }));
        }),

      listTracks: (packageName: string) =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;
          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });
          const url = `${base}/${edit.id}/tracks`;
          const res = yield* authedRequest({ method: 'GET', url });
          const parsed = yield* decodeJson({ store: 'google', url, res, schema: TracksResponse });
          yield* authedRequest({ method: 'DELETE', url: `${base}/${edit.id}` }).pipe(Effect.ignore);
          return (parsed.tracks ?? []).map((t): PlayTrack => ({
            track: t.track,
            releases: (t.releases ?? []).map((r): PlayTrackRelease => ({
              ...(r.name ? { name: r.name } : {}),
              ...(r.status ? { status: r.status } : {}),
              versionCodes: r.versionCodes ?? [],
              ...(r.userFraction != null ? { userFraction: r.userFraction } : {}),
              ...(r.releaseNotes ? { releaseNotes: r.releaseNotes } : {}),
            })),
          }));
        }),

      setTrackRelease: ({ packageName, track, release }) =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;
          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });
          const trackUrl = `${base}/${edit.id}/tracks/${encodeURIComponent(track)}`;
          const putRes = yield* authedRequest({
            method: 'PUT',
            url: trackUrl,
            body: JSON.stringify({ track, releases: [release] }),
          });
          yield* ensureOk(trackUrl, putRes);
          const commitUrl = `${base}/${edit.id}:commit`;
          const commitRes = yield* authedRequest({ method: 'POST', url: commitUrl });
          yield* ensureOk(commitUrl, commitRes);
        }),

      replyToReview: ({
        packageName,
        reviewId,
        text,
      }: {
        packageName: string;
        reviewId: string;
        text: string;
      }) =>
        Effect.gen(function* () {
          const url = `${PLAY_BASE_URL}/applications/${packageName}/reviews/${encodeURIComponent(reviewId)}:reply`;
          const res = yield* authedRequest({
            method: 'POST',
            url,
            body: JSON.stringify({ replyText: text }),
          });
          yield* expectJson({ store: 'google', url, res });
        }),

      getDetails: (packageName: string) =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;
          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });
          const url = `${base}/${edit.id}/details`;
          const res = yield* authedRequest({ method: 'GET', url });
          const details = yield* decodeJson({ store: 'google', url, res, schema: Details });
          yield* authedRequest({ method: 'DELETE', url: `${base}/${edit.id}` }).pipe(Effect.ignore);
          return details;
        }),

      getImages: (packageName: string, language = 'en-US') =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;
          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });

          const counts: Array<PlayImageCount> = [];
          for (const type of PLAY_IMAGE_TYPES) {
            const url = `${base}/${edit.id}/listings/${language}/${type}`;
            const res = yield* authedRequest({ method: 'GET', url });
            const parsed = yield* decodeJson({ store: 'google', url, res, schema: ImagesResponse });
            counts.push({ type, count: parsed.images?.length ?? 0 });
          }

          yield* authedRequest({ method: 'DELETE', url: `${base}/${edit.id}` }).pipe(Effect.ignore);
          return counts;
        }),

      listImages: ({ packageName, sets }) =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;
          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });

          const out: Array<PlayImageSet> = [];
          for (const { language, imageType } of sets) {
            const url = `${base}/${edit.id}/listings/${language}/${imageType}`;
            const res = yield* authedRequest({ method: 'GET', url });
            if (res.status === 404) {
              out.push({ language, imageType, images: [] });
              continue;
            }
            const parsed = yield* decodeJson({ store: 'google', url, res, schema: ImagesResponse });
            out.push({
              language,
              imageType,
              images: (parsed.images ?? []).map((image): PlayImage => ({
                ...(image.id ? { id: image.id } : {}),
                ...(image.sha1 ? { sha1: image.sha1 } : {}),
                ...(image.sha256 ? { sha256: image.sha256 } : {}),
              })),
            });
          }

          yield* authedRequest({ method: 'DELETE', url: `${base}/${edit.id}` }).pipe(Effect.ignore);
          return out;
        }),

      setTrackReleaseNotes: ({ packageName, track, notes, versionCode }) =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;
          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });

          const trackUrl = `${base}/${edit.id}/tracks/${track}`;
          const getRes = yield* authedRequest({ method: 'GET', url: trackUrl });
          // Round-trip the raw track so unmodelled release fields survive the PUT.
          const raw = (yield* expectJson({ store: 'google', url: trackUrl, res: getRes })) as {
            track?: string;
            releases?: ReadonlyArray<MutableRelease>;
          };
          const releases: Array<MutableRelease> = Array.isArray(raw.releases)
            ? raw.releases.map((r) => ({ ...r }))
            : [];

          const drafts = releases.filter((r) => r.status === 'draft');
          const targets = versionCode
            ? releases.filter((r) => r.versionCodes?.includes(versionCode))
            : drafts.length > 0
              ? drafts
              : releases.length > 0
                ? [releases.reduce((a, b) => (maxVersionCode(b) > maxVersionCode(a) ? b : a))]
                : [];

          if (targets.length === 0 || notes.length === 0) {
            // Nothing to attach → abandon the edit, commit nothing.
            yield* authedRequest({ method: 'DELETE', url: `${base}/${edit.id}` }).pipe(
              Effect.ignore,
            );
            return {
              applied: 0,
              track,
              releases: releases.map(summarize),
              committed: false,
            } satisfies SetReleaseNotesResult;
          }

          for (const r of targets) r.releaseNotes = notes;

          const putRes = yield* authedRequest({
            method: 'PUT',
            url: trackUrl,
            body: JSON.stringify({ track: raw.track ?? track, releases }),
          });
          yield* ensureOk(trackUrl, putRes);

          const commitUrl = `${base}/${edit.id}:commit`;
          const commitRes = yield* authedRequest({ method: 'POST', url: commitUrl });
          yield* ensureOk(commitUrl, commitRes);

          return {
            applied: targets.length,
            track,
            releases: targets.map(summarize),
            committed: true,
          } satisfies SetReleaseNotesResult;
        }),

      updateListings: ({ packageName, listings, details }) =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;
          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });

          const written: Array<string> = [];
          for (const listing of listings) {
            const url = `${base}/${edit.id}/listings/${listing.language}`;
            const res = yield* authedRequest({
              method: 'PUT',
              url,
              body: JSON.stringify(listing),
            });
            yield* ensureOk(url, res);
            written.push(listing.language);
          }

          // `details` is account-visible contact info, not per-language, so it is
          // a separate resource inside the same edit.
          let detailsWritten = false;
          if (details && Object.keys(details).length > 0) {
            const url = `${base}/${edit.id}/details`;
            const res = yield* authedRequest({
              method: 'PATCH',
              url,
              body: JSON.stringify(details),
            });
            yield* ensureOk(url, res);
            detailsWritten = true;
          }

          const commitUrl = `${base}/${edit.id}:commit`;
          const commitRes = yield* authedRequest({ method: 'POST', url: commitUrl });
          yield* ensureOk(commitUrl, commitRes);

          return {
            languages: written,
            detailsWritten,
            committed: true,
          } satisfies PlayPushResult;
        }),

      uploadImages: ({ packageName, images, onSet }) =>
        Effect.gen(function* () {
          const base = `${PLAY_BASE_URL}/applications/${packageName}/edits`;
          const insertRes = yield* authedRequest({ method: 'POST', url: base });
          const edit = yield* decodeJson({
            store: 'google',
            url: base,
            res: insertRes,
            schema: EditResponse,
          });

          const uploaded: Array<{
            language: string;
            imageType: string;
            count: number;
            cleared: boolean;
          }> = [];

          for (const image of images) {
            const listingBase = `${base}/${edit.id}/listings/${image.language}/${image.imageType}`;
            const deleteRes = yield* authedRequest({ method: 'DELETE', url: listingBase });
            yield* ensureOk(listingBase, deleteRes);

            for (const file of image.files) {
              // Play's media upload lives on a different path prefix than the
              // rest of the API (`/upload/androidpublisher/...`).
              const url =
                `${PLAY_UPLOAD_BASE_URL}/applications/${packageName}/edits/${edit.id}` +
                `/listings/${image.language}/${image.imageType}?uploadType=media`;
              const res = yield* authedRequest({
                method: 'POST',
                url,
                body: file.bytes,
                contentType: 'image/png',
              });
              yield* ensureOk(url, res);
            }

            const set = {
              language: image.language,
              imageType: image.imageType,
              count: image.files.length,
              cleared: true,
            };
            uploaded.push(set);
            if (onSet) yield* onSet(set);
          }

          const commitUrl = `${base}/${edit.id}:commit`;
          const commitRes = yield* authedRequest({ method: 'POST', url: commitUrl });
          yield* ensureOk(commitUrl, commitRes);

          return { uploaded, committed: true } satisfies PlayImageUploadResult;
        }),
    };
  }),
);
