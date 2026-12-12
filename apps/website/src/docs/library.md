# Library

Everything the command line does is in the package as Effect code you can call yourself: to build your own commands, or to base other store tooling on it.

```sh
npm install @billie-coop/space-elevator effect
```

## A first program

```ts
import { Effect } from 'effect';
import { loadStoreWorkspace, PlayClient, StoreManagerLive } from '@billie-coop/space-elevator';

const program = Effect.gen(function* () {
  const ws = yield* loadStoreWorkspace('path/to/app');
  const play = yield* PlayClient;
  return yield* play.getListings(ws.android?.packageName ?? 'com.example.app');
});

Effect.runPromise(program.pipe(Effect.provide(StoreManagerLive)));
```

`StoreManagerLive` wires both store clients, their auth and a `fetch` transport. It reads the [credentials](#getting-started/credentials) from Effect's `ConfigProvider`, which is `process.env` unless you provide another.

## What's in it

| Part                | Main exports                                                                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listing files       | `loadStoreWorkspace`, `loadAppleStoreConfig`, `loadPlayStoreConfig`, `writeAppleStoreConfig`, `writePlayStoreConfig`, and the schemas `AppleStoreConfig`, `PlayStoreConfig`, `AppleListing`, `PlayListing` |
| Store clients       | `AscClient` (App Store Connect) and `PlayClient` (Google Play Developer API), services with a method per API call                                                                                          |
| Pulling             | `pullWorkspace`, `pullApple`, `pullPlay`                                                                                                                                                                   |
| Screenshots         | `DEVICE_FAMILIES`, `resolveScreenshotFiles`, `inspectAppleScreenshots`, `inspectPlayImages`                                                                                                                |
| Releasing           | `readAppleReleaseState`, `readPlayReleaseState`, `releaseApprovedAppleVersion`, `waitUntilLive`, `passedReview`                                                                                            |
| Reviews and ratings | `listAppleReviews`, `listPlayReviews`, `summarize`, `getPlayRatings`, `getPlayReviewHistory`                                                                                                               |
| Auth                | `AppleAuth`, `GoogleAuth`, `signAppleJwt`, `signGoogleJwt`                                                                                                                                                 |
| Transport           | `HttpClient`, `HttpClientLive`, `HttpClientTest`, `withTransientRetry`, `withRateLimitPacing`                                                                                                              |
| Errors              | `StoreConfigError`, `StoreApiError`, `AuthError`, `HttpError`, and the `StoreError` union                                                                                                                  |

The [API reference](api/index.html) lists every export with its types.

## Releasing an approved version

The [`submit-review`](#commands/submit-review), [`status`](#commands/status) and [`go-live`](#commands/go-live) commands are built on these pieces. Use them to build a release flow of your own.

| Export                                          | What                                                                                                                                                                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `readAppleReleaseState`                         | Where the App Store version (`ios`, `versionString`) stands, with its `releaseType` and phased release. Read-only                                                                                                    |
| `readPlayReleaseState`                          | Where the Play release stands on a `track` (`production` by default), matched by `versionCode`, else by the version in the release's name. Read-only                                                                 |
| `releaseApprovedAppleVersion`                   | Releases the App Store version if it's approved; does nothing if it's already live; fails with `VersionNotApproved` otherwise, having sent nothing                                                                   |
| `waitUntilLive`                                 | Polls every `interval` until the version is live on each store given (`ios`, `android`, or both). Fails at once with `VersionNotApproved` if a store hasn't passed review, or with `LiveWaitTimeout` after `timeout` |
| `passedReview`                                  | True for the statuses `approved` and `live`                                                                                                                                                                          |
| `planAppleSubmitReview`, `planPlaySubmitReview` | What submitting for review would do, and the `problems` that stop it (empty when it's ready). Read-only                                                                                                              |
| `submitAppleForReview`, `submitPlayForReview`   | Submit a plan; fail with `NotReadyForReview` if it has problems, having sent nothing; do nothing if it's already in review                                                                                           |

Each state has a `status`: `approved` (passed review, waiting to be released), `live`, `not-reviewed`, `rejected` or `missing`. Each also has the store's own `state`, as `describeReleaseState` prints it.

What each store allows:

- **App Store:** set the version to **Manually release this version** (`releaseType` `MANUAL`), so that after approval it waits as `PENDING_DEVELOPER_RELEASE`. `releaseApprovedAppleVersion` sends App Store Connect's release request. A version with a phased release starts its 7 days; otherwise it goes to everyone.
- **Google Play:** turn on **Managed publishing** in Play Console, so an approved release waits as `RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED`. Play's API reports that state, but no API call publishes the release. That stays **Publish changes** in Play Console's Publishing overview, by hand or a browser script of your own. `waitUntilLive` sees when it's done.

### Build your own command

A script like the `go-live` command, that refuses unless both stores have approved the version, releases it on the App Store, and waits for Google Play:

```ts
import { Data, Duration, Effect } from 'effect';
import {
  describeReleaseState,
  loadStoreWorkspace,
  passedReview,
  readAppleReleaseState,
  readPlayReleaseState,
  releaseApprovedAppleVersion,
  StoreManagerLive,
  waitUntilLive,
} from '@billie-coop/space-elevator';

class NotReady extends Data.TaggedError('NotReady')<{ readonly message: string }> {}

const goLive = (appDir: string, versionString: string) =>
  Effect.gen(function* () {
    const { ios, android } = yield* loadStoreWorkspace(appDir);
    if (!ios || !android) return yield* new NotReady({ message: 'this app needs both stores' });

    const apple = yield* readAppleReleaseState({ ios, versionString });
    const play = yield* readPlayReleaseState({ android, versionString });
    console.log(`App Store: ${describeReleaseState(apple)}`);
    console.log(`Google Play: ${describeReleaseState(play)}`);
    if (!passedReview(apple.status) || !passedReview(play.status)) {
      return yield* new NotReady({
        message: `${versionString} hasn't passed review on both stores`,
      });
    }

    yield* releaseApprovedAppleVersion({ ios, versionString });
    if (play.status === 'approved') {
      console.log('Now press Publish changes in Play Console (Publishing overview).');
    }
    yield* waitUntilLive({
      versionString,
      ios,
      android: { android },
      timeout: Duration.minutes(30),
      interval: Duration.seconds(30),
    });
    console.log(`${versionString} is live on both stores.`);
  });

Effect.runPromise(goLive('path/to/app', '1.2.0').pipe(Effect.provide(StoreManagerLive)));
```

Add a `--dry-run` that stops after the two reads, since they send nothing.

## Errors

Every operation is an Effect with typed errors, so a failure says what went wrong where it happened:

- `StoreConfigError`: a file didn't load or a value is wrong (an over-long field, an unknown device folder). `key` says which.
- `StoreApiError`: a store answered with an error. It has the `store`, the HTTP `status`, the `url` and the response `body`.
- `AuthError`: a store's token couldn't be made. It has the `store`.
- `HttpError`: the request didn't get an answer. It has the `method` and `url`.
- `VersionNotApproved`: a store hasn't approved the version, so it wasn't released or waited for. It has the `store` and the `status`.
- `LiveWaitTimeout`: `waitUntilLive` ran out of time. `waiting` lists the stores that still weren't live.
- `NotReadyForReview`: a version isn't ready to submit for review. It has the `store` and the `problems`.

```ts
const safe = program.pipe(
  Effect.catchTag('StoreApiError', (e) => Effect.logError(`${e.store} ${e.status}: ${e.body}`)),
);
```

## Testing without the stores

The store clients send every request through the `HttpClient` service. Swap in `HttpClientTest` with a function that answers each request, and your tests run offline, with no credentials. The package's own tests work this way, with Effect's `TestClock` for retries and waits.
