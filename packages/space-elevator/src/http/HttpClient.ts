import { Context, Data, Duration, Effect, Layer, Schedule } from 'effect';
import { HttpError } from '../errors';

export interface HttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers?: Record<string, string>;
  /**
   * `Uint8Array` is for image upload — both stores take raw bytes on a PUT/POST
   * rather than anything JSON-shaped. Test layers can still match on a string
   * body; they just see the array for binary requests.
   */
  readonly body?: string | Uint8Array;
}

export interface HttpResponse {
  readonly status: number;
  readonly body: string;
  /** Lower-cased names. Test layers usually leave it out. */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * The single transport seam for the whole package. Every store call goes
 * through this tag, so tests swap in a deterministic layer and never touch the
 * network — no `.p8`, no service account, no live App Store needed.
 */
export class HttpClient extends Context.Service<
  HttpClient,
  { readonly request: (req: HttpRequest) => Effect.Effect<HttpResponse, HttpError> }
>()('space-elevator/HttpClient') {}

/** The store briefly unavailable. A 429 is handled by {@link withRateLimitPacing}. */
const TRANSIENT_STATUSES = new Set([500, 502, 503, 504]);

/**
 * Methods safe to repeat after a 5xx or a dropped connection, where the server
 * may already have acted. A POST (create, upload, commit) is never repeated here.
 */
const REPEATABLE_METHODS = new Set(['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE']);

/** About 15s across four retries before giving up. */
export const TRANSIENT_RETRY: Schedule.Schedule<unknown> = Schedule.exponential('1 second').pipe(
  Schedule.jittered,
  Schedule.upTo({ times: 4 }),
);

class TransientResponse extends Data.TaggedError('TransientResponse')<{
  readonly response: HttpResponse;
}> {}

/**
 * Retry a request on transient failures. When retries run out, a transient
 * response comes back as-is, so callers report the store's own error.
 */
export const withTransientRetry =
  (args: {
    readonly request: (req: HttpRequest) => Effect.Effect<HttpResponse, HttpError>;
    readonly schedule?: Schedule.Schedule<unknown>;
  }) =>
  (req: HttpRequest): Effect.Effect<HttpResponse, HttpError> => {
    const repeatable = REPEATABLE_METHODS.has(req.method);
    return Effect.suspend(() => args.request(req)).pipe(
      Effect.filterOrFail(
        (response) => !(repeatable && TRANSIENT_STATUSES.has(response.status)),
        (response) => new TransientResponse({ response }),
      ),
      Effect.retry({
        schedule: args.schedule ?? TRANSIENT_RETRY,
        while: (e) => e._tag === 'TransientResponse' || repeatable,
      }),
      Effect.catchTag('TransientResponse', (e) => Effect.succeed(e.response)),
    );
  };

/** One host's request budget, as its last response reported it. */
export interface RateLimit {
  readonly limit: number;
  readonly remaining: number;
}

/**
 * App Store Connect's `X-Rate-Limit: user-hour-lim:3500;user-hour-rem:500;`.
 * The budget is per API key over a rolling hour: `remaining` is the limit minus
 * the requests made in the last 60 minutes, so it refills gradually, never all at once.
 */
export const parseRateLimit = (header: string | undefined): RateLimit | undefined => {
  if (!header) return undefined;
  const field = (name: string) => {
    const match = new RegExp(`${name}:(\\d+)`).exec(header);
    return match ? Number(match[1]) : undefined;
  };
  const limit = field('user-hour-lim');
  const remaining = field('user-hour-rem');
  return limit !== undefined && remaining !== undefined ? { limit, remaining } : undefined;
};

/** Below this many requests left, stop and wait for the rolling hour to free some. */
export const reserveOf = (limit: number): number => Math.max(25, Math.ceil(limit * 0.02));

/**
 * How long to wait before the next request to a host, given its last budget.
 * Plenty left: no wait. Under 15%: one request per `3600s / limit`, the rate
 * the budget refills at, so a shared key isn't drained. At the reserve: a minute.
 */
export const pauseBefore = (budget: RateLimit): Duration.Duration => {
  if (budget.remaining <= reserveOf(budget.limit)) return Duration.minutes(1);
  if (budget.remaining <= Math.ceil(budget.limit * 0.15)) {
    return Duration.millis(Math.ceil(3_600_000 / budget.limit));
  }
  return Duration.zero;
};

/** A rolling hour has fully refilled after 60 minutes; the rest covers clock skew. */
export const MAX_RATE_LIMITED_WAITS = 65;

class RateLimited extends Data.TaggedError('RateLimited')<{
  readonly response: HttpResponse;
}> {}

const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/**
 * Pace requests per host from the rate-limit header each response carries, and
 * on a 429 wait a minute and try again (up to {@link MAX_RATE_LIMITED_WAITS})
 * rather than fail. A 429 was refused outright, so even a POST is safe to repeat.
 * The budget is per API key, so this also slows down for another process using
 * the same key: both see the same `remaining`.
 */
export const withRateLimitPacing = (args: {
  readonly request: (req: HttpRequest) => Effect.Effect<HttpResponse, HttpError>;
  /** Told about each wait of a minute or more, so a long run doesn't look stuck. */
  readonly onWait?: (message: string) => Effect.Effect<void>;
}) => {
  const budgets = new Map<string, RateLimit>();
  const onWait = args.onWait ?? (() => Effect.void);
  return (req: HttpRequest): Effect.Effect<HttpResponse, HttpError> => {
    const origin = originOf(req.url);
    const host = origin.replace(/^https?:\/\//, '');

    const attempt = Effect.gen(function* () {
      const budget = budgets.get(origin);
      if (budget) {
        const pause = pauseBefore(budget);
        if (Duration.isGreaterThanOrEqualTo(pause, Duration.minutes(1))) {
          yield* onWait(
            `${host}: ${budget.remaining} of ${budget.limit} requests left this hour, waiting a minute`,
          );
        }
        if (Duration.isGreaterThan(pause, Duration.zero)) yield* Effect.sleep(pause);
      }
      const response = yield* args.request(req);
      const seen = parseRateLimit(response.headers?.['x-rate-limit']);
      if (seen) budgets.set(origin, seen);
      if (response.status !== 429) return response;
      // The minute's wait covers this budget; the next response reports a fresh one.
      budgets.delete(origin);
      return yield* new RateLimited({ response });
    });

    const waitAMinute = Schedule.spaced('1 minute').pipe(
      Schedule.upTo({ times: MAX_RATE_LIMITED_WAITS }),
      Schedule.tap(({ attempt: n }) =>
        onWait(
          `${host}: rate limited (HTTP 429), waiting a minute (${n}/${MAX_RATE_LIMITED_WAITS})`,
        ),
      ),
    );

    return attempt.pipe(
      Effect.retry({ schedule: waitAMinute, while: (e) => e._tag === 'RateLimited' }),
      Effect.catchTag('RateLimited', (e) => Effect.succeed(e.response)),
    );
  };
};

const fetchRequest = (req: HttpRequest): Effect.Effect<HttpResponse, HttpError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        // Node's fetch takes the bytes directly, but the DOM `BodyInit` this
        // typechecks against doesn't admit a Uint8Array — and a Buffer's
        // backing store is `ArrayBufferLike`, which a Blob won't take either
        // because it might be shared. Copying into a plain Uint8Array gives
        // the same request without an assertion.
        body: typeof req.body === 'object' ? new Blob([new Uint8Array(req.body)]) : req.body,
      });
      const body = await res.text();
      const headers: Record<string, string> = {};
      res.headers.forEach((value, name) => {
        headers[name] = value;
      });
      return { status: res.status, body, headers } satisfies HttpResponse;
    },
    catch: (cause) =>
      new HttpError({
        method: req.method,
        url: req.url,
        message: cause instanceof Error ? cause.message : 'fetch failed',
        cause,
      }),
  });

/** Live layer backed by the Node global `fetch`: paced, and retrying transient failures. */
export const HttpClientLive = Layer.sync(HttpClient, () =>
  HttpClient.of({
    request: withTransientRetry({
      request: withRateLimitPacing({
        request: fetchRequest,
        onWait: (message) => Effect.sync(() => console.log(`   ⏳ ${message}`)),
      }),
    }),
  }),
);

/**
 * Build a test layer from a handler. The handler returns the canned response
 * for a request (or throws to simulate a transport failure).
 */
export const HttpClientTest = (
  handler: (req: HttpRequest) => HttpResponse | Promise<HttpResponse>,
): Layer.Layer<HttpClient> =>
  Layer.succeed(
    HttpClient,
    HttpClient.of({
      request: (req) =>
        Effect.tryPromise({
          try: async () => handler(req),
          catch: (cause) =>
            new HttpError({
              method: req.method,
              url: req.url,
              message: cause instanceof Error ? cause.message : 'test transport failed',
              cause,
            }),
        }),
    }),
  );
