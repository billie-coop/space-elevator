import { Data } from 'effect';

/**
 * The typed error channel for the package. Every public Effect surfaces a union
 * of these, so callers (CLI, MCP server, tests) handle failures exhaustively
 * instead of catching opaque thrown values.
 */

export type StoreName = 'apple' | 'google';

/** A required secret/config value was missing or structurally invalid. */
export class StoreConfigError extends Data.TaggedError('StoreConfigError')<{
  readonly key: string;
  readonly message: string;
}> {}

/** JWT signing or OAuth token acquisition failed for a store. */
export class AuthError extends Data.TaggedError('AuthError')<{
  readonly store: StoreName;
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** A transport-level failure: the request never produced a usable HTTP response. */
export class HttpError extends Data.TaggedError('HttpError')<{
  readonly method: string;
  readonly url: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** The store returned a non-2xx response (rate limit, validation rejection, etc.). */
export class StoreApiError extends Data.TaggedError('StoreApiError')<{
  readonly store: StoreName;
  readonly status: number;
  readonly url: string;
  readonly body: string;
}> {}

export type StoreError = StoreConfigError | AuthError | HttpError | StoreApiError;

/** One what's-new note that names a version other than the one being shipped. */
export interface WhatsNewMismatch {
  readonly file: string;
  readonly locale: string;
  readonly found: string;
}

/**
 * A what's-new note names a different version than the app — stale release
 * notes from the last release. Raised before any store is touched.
 */
export class WhatsNewVersionMismatch extends Data.TaggedError('WhatsNewVersionMismatch')<{
  readonly expected: string;
  readonly mismatches: ReadonlyArray<WhatsNewMismatch>;
  readonly message: string;
}> {}

/** No processed (VALID) build appeared for the version before the wait ran out. */
export class BuildWaitTimeout extends Data.TaggedError('BuildWaitTimeout')<{
  readonly versionString: string;
  readonly minutes: number;
  readonly message: string;
}> {}

/** A version hasn't passed review on a store, so it can't be released or waited for. */
export class VersionNotApproved extends Data.TaggedError('VersionNotApproved')<{
  readonly store: StoreName;
  readonly versionString: string;
  /** A `ReleaseStatus`: not-reviewed, rejected or missing. */
  readonly status: string;
  readonly message: string;
}> {}

/** The version wasn't live on every store asked about before the wait ran out. */
export class LiveWaitTimeout extends Data.TaggedError('LiveWaitTimeout')<{
  readonly versionString: string;
  readonly minutes: number;
  /** The stores it was still waiting for. */
  readonly waiting: ReadonlyArray<StoreName>;
  readonly message: string;
}> {}

/** A version can't go to review yet: no build, no What's New, and so on. Raised before anything is sent. */
export class NotReadyForReview extends Data.TaggedError('NotReadyForReview')<{
  readonly store: StoreName;
  readonly versionString: string;
  /** Each thing that isn't ready, in words. */
  readonly problems: ReadonlyArray<string>;
  readonly message: string;
}> {}
