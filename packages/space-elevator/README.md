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
- `submit-review` sends the staged version to review: on the App Store as a manual release, and on Google Play as the production release with its notes. It refuses, sending nothing, when the build or listing isn't ready.
- `status` shows where the version stands with each store's review. `go-live` releases the approved App Store version and waits until it's live on both stores; Google Play's API can't publish a release held by managed publishing, so that stays Publish changes in Play Console, and `go-live` waits for it.
- The library has the same pieces, for building your own release command.
- `reviews` and `stats` read customer reviews and ratings from both stores. `reviews --json` prints them for scripts, including the Play reviews older than its API's last week (`--history-months`).
- `reply` posts a developer reply to a review on either store, after showing it. `apps` lists the apps on App Store Connect.
- `fetch` checks the credentials and lists what each store has, and `screenshots` counts the live screenshots on each store.

It doesn't build, sign or upload builds: upload with `eas submit` or the store's own tools.

## Store support

What it does on each store. The same chart, with links, is on the docs site's [Store support](https://billie-coop.github.io/space-elevator/#support) page.

<!-- support-chart:start (generated: edit apps/website/src/support.ts, then run `bun run support`) -->

✅ space-elevator does it · ❌ it doesn't yet: use the store's console · — the store has no such thing

### Listing text

Per locale in `stores/{ios,android}/metadata.json`, written by `push` and read by `pull`.

| Feature                    | App Store                                  | Google Play                       |
| -------------------------- | ------------------------------------------ | --------------------------------- |
| App name                   | ✅ `name`                                  | ✅ `title`                        |
| Subtitle                   | ✅ `subtitle`                              | —                                 |
| Short description          | —                                          | ✅ `shortDescription`             |
| Description                | ✅ `description`                           | ✅ `fullDescription`              |
| Keywords                   | ✅ `keywords`                              | —                                 |
| Promotional text           | ✅ `promotionalText`                       | —                                 |
| What's New / release notes | ✅ `whatsNew`, by `release`                | ✅ `whatsNew`, by `release`       |
| Website                    | ✅ `marketingUrl`                          | ✅ `contactWebsite`               |
| Support contact            | ✅ `supportUrl`                            | ✅ `contactEmail`, `contactPhone` |
| Privacy policy             | ✅ `privacyPolicyUrl`, `privacyPolicyText` | ❌ not in Play's API              |
| Default language           | ❌                                         | ✅ `defaultLanguage`              |
| Adding a language          | ✅                                         | ✅                                |

### App details

Top-level fields in `metadata.json`, written by `push`.

| Feature                     | App Store                                 | Google Play                      |
| --------------------------- | ----------------------------------------- | -------------------------------- |
| Category                    | ✅ `primaryCategory`, `secondaryCategory` | ❌ not in Play's API             |
| Copyright                   | ✅ `copyright`                            | —                                |
| Price                       | ✅ `price`                                | ❌                               |
| Availability (countries)    | ✅ `availability`                         | ❌                               |
| Age rating / content rating | ✅ `ageRating`                            | ❌ questionnaire in Play Console |
| Content rights              | ✅ `contentRights`                        | —                                |
| App Privacy / Data safety   | ❌                                        | ❌                               |

### Screenshots, media and marketing assets

Image folders per locale and device, uploaded by `upload` when they differ from live.

| Feature                                               | App Store                  | Google Play                 |
| ----------------------------------------------------- | -------------------------- | --------------------------- |
| Phone screenshots                                     | ✅ iPhone 6.9", 6.5", 5.5" | ✅ phone                    |
| Tablet screenshots                                    | ✅ iPad 13", 12.9"         | ✅ 7" and 10" tablet        |
| Watch screenshots                                     | ✅ Apple Watch             | ❌ Wear OS                  |
| TV screenshots                                        | ❌                         | ❌                          |
| Mac and Vision Pro screenshots                        | ❌                         | —                           |
| Chromebook screenshots                                | —                          | ❌                          |
| Preview video                                         | ❌ app previews            | ✅ `video` (YouTube)        |
| Feature graphic                                       | —                          | ✅ `feature-graphic` folder |
| Search results asset (iOS 27)                         | ✅ `search-results` folder | —                           |
| Product page header (iOS 27)                          | ❌                         | —                           |
| App icon                                              | — comes from the build     | ❌                          |
| TV banner                                             | —                          | ❌                          |
| Custom product pages / custom store listings          | ❌                         | ❌                          |
| Product page optimization / store listing experiments | ❌                         | ❌                          |
| In-App Events / promotional content                   | ❌                         | ❌                          |

### App Review

| Feature                   | App Store                | Google Play                   |
| ------------------------- | ------------------------ | ----------------------------- |
| Review notes              | ✅ `review.notes`        | —                             |
| Review contact            | ✅ `review.contact*`     | —                             |
| Demo account / app access | ✅ `review.demoAccount*` | ❌ App access in Play Console |
| Submit for review         | ✅ `submit-review`       | ✅ `submit-review`            |
| Messages with App Review  | ❌                       | —                             |

### Versions, builds and releases

Commands `release`, `ship`, `submit-review`, `status` and `go-live`, and the same pieces in the library.

| Feature                         | App Store                   | Google Play                                      |
| ------------------------------- | --------------------------- | ------------------------------------------------ |
| Create the next version         | ✅ `release`                | — releases live on tracks                        |
| Attach the build                | ✅ `release`                | — uploading the build makes the release          |
| Build and upload builds         | ❌                          | ❌                                               |
| Testing release notes           | ❌ TestFlight               | ✅ internal track                                |
| Promote to production           | —                           | ✅ `submit-review`, full or staged (`--rollout`) |
| Read review and release state   | ✅ `status`                 | ✅ `status`                                      |
| Release an approved version     | ✅ `go-live`                | ❌ no API: Publish changes in Play Console       |
| Wait until a version is live    | ✅ `go-live`                | ✅ `go-live`                                     |
| Phased release / staged rollout | ❌ reads it, doesn't set it | ❌                                               |

### Reviews and ratings

| Feature                | App Store             | Google Play                                |
| ---------------------- | --------------------- | ------------------------------------------ |
| Read customer reviews  | ✅ `reviews`          | ✅ `reviews`; older ones from report files |
| Reply to a review      | ✅ `reply`            | ✅ `reply`                                 |
| Average of all ratings | ❌ not in Apple's API | ✅ `stats`, from report files              |

### Other

| Feature                            | App Store | Google Play |
| ---------------------------------- | --------- | ----------- |
| In-app purchases and subscriptions | ❌        | ❌          |
| Testers and test groups            | ❌        | ❌          |
| Analytics                          | ❌        | ❌          |
| Mac App Store apps                 | ❌        | —           |

<!-- support-chart:end -->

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
- `ios/screenshots/<locale>/search-results/` holds the App Store search results asset (iOS 27), one 3840 × 2560 image per locale. It goes through the app's asset library and is reviewed with the version.
- The version comes from `app.json` (`expo.version`), or from a `build.zig.zon` named by `versionFile` in `stores/ios/metadata.json`. `RELEASE_VERSION` overrides both.
- An app with only `stores/ios` (or only `stores/android`) skips the other store.

## For coding agents

The package ships an agent skill, [`skills/space-elevator/SKILL.md`](./skills/space-elevator/SKILL.md). It has agents change the listing files and push them, rather than typing into App Store Connect or Play Console, and it lists what still needs the console. Point your agent at it, or copy it to its skills folder: it's in `node_modules/@billie-coop/space-elevator/skills/` once installed.

## Library

```ts
import { Effect } from "effect";
import {
	loadStoreWorkspace,
	PlayClient,
	StoreManagerLive,
} from "@billie-coop/space-elevator";

const program = Effect.gen(function* () {
	const ws = yield* loadStoreWorkspace("path/to/app");
	const play = yield* PlayClient;
	return yield* play.getListings(ws.android?.packageName ?? "com.example.app");
});

Effect.runPromise(program.pipe(Effect.provide(StoreManagerLive)));
```

Every operation is an Effect with typed errors. The store clients sit behind an `HttpClient` service, so tests run offline with `HttpClientTest`.

## License

MIT
