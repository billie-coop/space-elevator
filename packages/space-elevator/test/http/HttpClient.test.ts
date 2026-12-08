import { Clock, Duration, Effect, Fiber, Schedule } from 'effect';
import { TestClock } from 'effect/testing';
import { describe, expect, it } from 'vite-plus/test';
import { HttpError } from '../../src/errors';
import {
  type HttpRequest,
  type HttpResponse,
  MAX_RATE_LIMITED_WAITS,
  parseRateLimit,
  pauseBefore,
  withRateLimitPacing,
  withTransientRetry,
} from '../../src/http/HttpClient';

/** Serves `statuses` in order (a `null` is a dropped connection), recording each attempt. */
const scripted = (statuses: ReadonlyArray<number | null>) => {
  let attempts = 0;
  const request = (req: HttpRequest): Effect.Effect<HttpResponse, HttpError> =>
    Effect.suspend(() => {
      const status = statuses[Math.min(attempts, statuses.length - 1)];
      attempts++;
      return status === null || status === undefined
        ? Effect.fail(
            new HttpError({ method: req.method, url: req.url, message: 'socket hang up' }),
          )
        : Effect.succeed({ status, body: '' });
    });
  return { request, attempts: () => attempts };
};

const send = (args: {
  readonly method: string;
  readonly statuses: ReadonlyArray<number | null>;
}) => {
  const server = scripted(args.statuses);
  const run = withTransientRetry({ request: server.request, schedule: Schedule.recurs(4) });
  return Effect.runPromise(
    Effect.result(run({ method: args.method, url: 'https://store.test/x' })),
  ).then((result) => ({ result, attempts: server.attempts() }));
};

describe('withTransientRetry', () => {
  it('retries a GET through 503s until it succeeds', async () => {
    const { result, attempts } = await send({ method: 'GET', statuses: [503, 502, 200] });
    expect(attempts).toBe(3);
    expect(result).toMatchObject({ _tag: 'Success', success: { status: 200 } });
  });

  it('gives up after the schedule and returns the last transient response', async () => {
    const { result, attempts } = await send({ method: 'GET', statuses: [503] });
    expect(attempts).toBe(5);
    expect(result).toMatchObject({ _tag: 'Success', success: { status: 503 } });
  });

  it('retries a dropped connection on a repeatable method', async () => {
    const { result, attempts } = await send({ method: 'PUT', statuses: [null, 200] });
    expect(attempts).toBe(2);
    expect(result).toMatchObject({ _tag: 'Success', success: { status: 200 } });
  });

  it('never repeats a POST after a 5xx or a dropped connection', async () => {
    const fiveHundred = await send({ method: 'POST', statuses: [503, 200] });
    expect(fiveHundred.attempts).toBe(1);
    expect(fiveHundred.result).toMatchObject({ _tag: 'Success', success: { status: 503 } });

    const dropped = await send({ method: 'POST', statuses: [null, 200] });
    expect(dropped.attempts).toBe(1);
    expect(dropped.result).toMatchObject({ _tag: 'Failure' });
  });

  it('leaves a 429 to the rate-limit pacing', async () => {
    const { attempts } = await send({ method: 'GET', statuses: [429, 200] });
    expect(attempts).toBe(1);
  });

  it('does not retry a client error', async () => {
    const { attempts } = await send({ method: 'GET', statuses: [404, 200] });
    expect(attempts).toBe(1);
  });
});

describe('parseRateLimit', () => {
  it("reads Apple's header", () => {
    expect(parseRateLimit('user-hour-lim:3500;user-hour-rem:500;')).toEqual({
      limit: 3500,
      remaining: 500,
    });
  });

  it('ignores a missing or unrecognised header', () => {
    expect(parseRateLimit(undefined)).toBeUndefined();
    expect(parseRateLimit('something-else:1;')).toBeUndefined();
  });
});

describe('pauseBefore', () => {
  const ms = (remaining: number) => Duration.toMillis(pauseBefore({ limit: 3600, remaining }));

  it('does not wait while plenty is left', () => {
    expect(ms(3000)).toBe(0);
    expect(ms(541)).toBe(0);
  });

  it('spaces requests at the refill rate once under 15%', () => {
    expect(ms(540)).toBe(1000);
    expect(ms(73)).toBe(1000);
  });

  it('waits a minute at the reserve', () => {
    expect(ms(72)).toBe(60_000);
    expect(ms(0)).toBe(60_000);
  });
});

/** Serves `responses` in order (the last repeats), recording each request and its time. */
const paced = (responses: ReadonlyArray<HttpResponse>) => {
  const requests: Array<string> = [];
  const times: Array<number> = [];
  const waits: Array<string> = [];
  const run = withRateLimitPacing({
    request: (req) =>
      Effect.gen(function* () {
        times.push(yield* Clock.currentTimeMillis);
        requests.push(req.url);
        return (
          responses[Math.min(requests.length - 1, responses.length - 1)] ?? {
            status: 200,
            body: '',
          }
        );
      }),
    onWait: (message) => Effect.sync(() => waits.push(message)),
  });
  /** The pauses between requests, in ms. */
  const pauses = () => times.slice(1).flatMap((t, i) => (t > times[i]! ? [t - times[i]!] : []));
  return { run, requests, pauses, waits };
};

/** Run on a test clock, moved on two hours: longer than any wait here. */
const onTestClock = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(effect);
      yield* TestClock.withLive(Effect.sleep('25 millis'));
      yield* TestClock.adjust('2 hours');
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );

const withBudget = (remaining: number, status = 200): HttpResponse => ({
  status,
  body: '',
  headers: { 'x-rate-limit': `user-hour-lim:3600;user-hour-rem:${remaining};` },
});

const asc = (path: string): HttpRequest => ({
  method: 'POST',
  url: `https://api.appstoreconnect.apple.com${path}`,
});

describe('withRateLimitPacing', () => {
  it('sends straight away while the budget is healthy', async () => {
    const server = paced([withBudget(3000)]);
    await onTestClock(Effect.all([server.run(asc('/a')), server.run(asc('/b'))]));
    expect(server.requests).toHaveLength(2);
    expect(server.pauses()).toEqual([]);
  });

  it('slows down, then pauses, as the budget runs low', async () => {
    const server = paced([withBudget(500), withBudget(40), withBudget(3000)]);
    await onTestClock(Effect.forEach(['/a', '/b', '/c'], (path) => server.run(asc(path))));
    expect(server.pauses()).toEqual([1000, 60_000]);
    expect(server.waits).toEqual([
      'api.appstoreconnect.apple.com: 40 of 3600 requests left this hour, waiting a minute',
    ]);
  });

  it('keeps a budget per host', async () => {
    const server = paced([withBudget(10), { status: 200, body: '' }]);
    await onTestClock(
      Effect.all([
        server.run(asc('/a')),
        server.run({ method: 'PUT', url: 'https://upload.example/part' }),
      ]),
    );
    expect(server.pauses()).toEqual([]);
  });

  it('waits a minute on a 429 and repeats the request, even a POST', async () => {
    const server = paced([withBudget(0, 429), withBudget(0, 429), withBudget(80, 201)]);
    const response = await onTestClock(server.run(asc('/v1/appScreenshots')));
    expect(response.status).toBe(201);
    expect(server.requests).toHaveLength(3);
    // The 429's own rem:0 doesn't add a second wait on top of the minute.
    expect(server.pauses()).toEqual([60_000, 60_000]);
    expect(server.waits).toEqual([
      'api.appstoreconnect.apple.com: rate limited (HTTP 429), waiting a minute (1/65)',
      'api.appstoreconnect.apple.com: rate limited (HTTP 429), waiting a minute (2/65)',
    ]);
  });

  it('gives up and returns the 429 once a full hour of waits has passed', async () => {
    const server = paced([{ status: 429, body: 'RATE_LIMIT_EXCEEDED' }]);
    const response = await onTestClock(server.run(asc('/a')));
    expect(response.status).toBe(429);
    expect(server.requests).toHaveLength(MAX_RATE_LIMITED_WAITS + 1);
    expect(server.pauses()).toHaveLength(MAX_RATE_LIMITED_WAITS);
    expect(server.waits).toHaveLength(MAX_RATE_LIMITED_WAITS);
  });
});
