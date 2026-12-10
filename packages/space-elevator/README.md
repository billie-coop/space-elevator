# space-elevator

A command line and TypeScript library for App Store and Google Play listings. Each app keeps its listing in JSON files next to its code, and space-elevator reads, diffs and writes them through the App Store Connect and Google Play APIs.

We use it ourselves for our apps, and it works for us. If it's useful to you, use it, or base your own tooling on it.

It's built on [Effect](https://effect.website). Mac App Store apps aren't supported yet.

Docs: [billie-coop.github.io/space-elevator](https://billie-coop.github.io/space-elevator/)

## What it does

- `pull` writes the live listings into `stores/ios/metadata.json` and `stores/android/metadata.json`.
- `push` shows a field-by-field diff against the live listings and writes it after you confirm.
- `upload` uploads screenshots from folders, skipping sets that already match.
- `release` stages the next version: creates or reuses the App Store version, attaches the build and writes What's New. On Google Play it sets the release notes on the draft internal release.
- `ship` does `release`, `push` and `upload` as one plan, waiting for App Store Connect to process the build.
- `go-live` releases a version once both stores have approved it, and refuses while either hasn't. It releases the App Store version itself; Google Play has no API for publishing an approved release, so it names the Play Console step and waits until Play shows it published.
- `reviews` and `stats` read customer reviews and ratings from both stores. `reviews --json` prints them for scripts, including the Play reviews older than its API's last week (`--history-months`).
- `reply` posts a developer reply to a review on either store, after showing it. `apps` lists the apps on App Store Connect.
- `fetch` checks the credentials and lists what each store has, and `screenshots` counts the live screenshots on each store.

It stops before Submit for Review: that stays a step you take in App Store Connect and Play Console. After review, `go-live` takes over. It doesn't build, sign or upload builds.

## Install

```sh
npm install --save-dev @billie-coop/space-elevator
```

Node 22 or later.

## Credentials

space-elevator reads these environment variables. Set one store's, or both.

| Variable                              | What                                                             |
| ------------------------------------- | ---------------------------------------------------------------- |
| `APP_STORE_CONNECT_ISSUER_ID`         | App Store Connect API issuer ID                                  |
| `APP_STORE_CONNECT_KEY_ID`            | API key ID                                                       |
| `APP_STORE_CONNECT_PRIVATE_KEY`       | Contents of the `.p8` key file (newlines may be written as `\n`) |
| `GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL` | Google Play service account email                                |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`  | The service account's private key (PEM)                          |

`stats` also reads the Play reports bucket named in `reportsBucket`, with the service account or with `gcloud auth application-default login`. `doctor` checks that access and needs no store credentials.

## Usage

```sh
space-elevator pull path/to/app
space-elevator push path/to/app --dry-run
space-elevator ship path/to/app --dry-run
space-elevator --help
```

The app folder defaults to the current folder. Commands that write show their plan first and ask you to type `push`; `--dry-run` shows the plan only, and `--yes` skips the question.

## Files

```
my-app/
  stores/
    ios/metadata.json
    android/metadata.json
    ios/screenshots/<locale>/<device>/*.png
    android/screenshots/<locale>/<device>/*.png
```

- To start, write `{ "bundleId": "com.example.app", "locales": {} }` in `ios/metadata.json` (and `packageName` in `android/metadata.json`), then run `pull` to fill in the rest. The repo's `examples/my-app` has a filled-in pair.
- Field lengths are checked when the files load, so an over-long subtitle fails before anything is sent.
- A field left out of the file is left alone on the store; push never deletes.
- Screenshots upload in filename order. A `screenshots` map in `metadata.json` can point a locale and device at another folder.
- The version comes from `app.json` (`expo.version`), or from a `build.zig.zon` named by `versionFile` in `stores/ios/metadata.json`. `RELEASE_VERSION` overrides both.
- An app with only `stores/ios` (or only `stores/android`) skips the other store.

## For coding agents

The package ships an agent skill, [`skills/space-elevator/SKILL.md`](./skills/space-elevator/SKILL.md). It has agents change the listing files and push them, rather than typing into App Store Connect or Play Console, and it lists what still needs the console. Point your agent at it, or copy it to its skills folder: it's in `node_modules/@billie-coop/space-elevator/skills/` once installed.

## Library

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

Every operation is an Effect with typed errors. The store clients sit behind an `HttpClient` service, so tests run offline with `HttpClientTest`.

## License

MIT
