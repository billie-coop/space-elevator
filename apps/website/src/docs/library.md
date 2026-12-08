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
| Reviews and ratings | `listAppleReviews`, `listPlayReviews`, `summarize`, `getPlayRatings`, `getPlayReviewHistory`                                                                                                               |
| Auth                | `AppleAuth`, `GoogleAuth`, `signAppleJwt`, `signGoogleJwt`                                                                                                                                                 |
| Transport           | `HttpClient`, `HttpClientLive`, `HttpClientTest`, `withTransientRetry`, `withRateLimitPacing`                                                                                                              |
| Errors              | `StoreConfigError`, `StoreApiError`, `AuthError`, `HttpError`, and the `StoreError` union                                                                                                                  |

The [API reference](api/index.html) lists every export with its types.

## Errors

Every operation is an Effect with typed errors, so a failure says what went wrong where it happened:

- `StoreConfigError`: a file didn't load or a value is wrong (an over-long field, an unknown device folder). `key` says which.
- `StoreApiError`: a store answered with an error. It has the `store`, the HTTP `status`, the `url` and the response `body`.
- `AuthError`: a store's token couldn't be made. It has the `store`.
- `HttpError`: the request didn't get an answer. It has the `method` and `url`.

```ts
const safe = program.pipe(
  Effect.catchTag('StoreApiError', (e) => Effect.logError(`${e.store} ${e.status}: ${e.body}`)),
);
```

## Testing without the stores

The store clients send every request through the `HttpClient` service. Swap in `HttpClientTest` with a function that answers each request, and your tests run offline, with no credentials. The package's own tests work this way, with Effect's `TestClock` for retries and waits.
