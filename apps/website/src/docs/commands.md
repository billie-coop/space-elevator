# Commands

```sh
space-elevator <command> [app-dir] [flags]
```

`app-dir` is the folder that holds `stores/`, and defaults to the current folder. `space-elevator --help` and `space-elevator <command> --help` list the same flags as this page.

Every command but `doctor` needs at least one store's [credentials](#getting-started/credentials).

| Command                                    | Writes      | What                                                            |
| ------------------------------------------ | ----------- | --------------------------------------------------------------- |
| [`fetch`](#commands/fetch)                 | nothing     | Check the credentials and list what each store has              |
| [`pull`](#commands/pull)                   | local files | Overwrite `stores/*/metadata.json` with the live listings       |
| [`push`](#commands/push)                   | stores      | Write the local listings to both stores, after a diff           |
| [`upload`](#commands/upload)               | stores      | Upload the screenshots that differ from live                    |
| [`release`](#commands/release)             | stores      | Stage the next release: version, build and What's New           |
| [`ship`](#commands/ship)                   | stores      | `release`, `push`, wait for the build and `upload`, as one plan |
| [`submit-review`](#commands/submit-review) | stores      | Send the staged version to review on both stores                |
| [`status`](#commands/status)               | nothing     | Where the version stands with review and release                |
| [`go-live`](#commands/go-live)             | stores      | Release the approved version, and wait until it's live          |
| [`screenshots`](#commands/screenshots)     | nothing     | Count the live screenshots on each store                        |
| [`reviews`](#commands/reviews)             | nothing     | Recent reviews from both stores, as text or JSON                |
| [`reply`](#commands/reply)                 | stores      | Reply to a customer review, after showing the reply             |
| [`apps`](#commands/apps)                   | nothing     | List the apps on App Store Connect, with their app ids          |
| [`stats`](#commands/stats)                 | nothing     | Ratings and review history                                      |
| [`doctor`](#commands/doctor)               | nothing     | Check access to the Play reports bucket                         |

## Writing safely

The commands that write to a store (`push`, `upload`, `release`, `ship`, `submit-review`, `go-live` and `reply`) show their plan before they write.

| Flag        | What                                     |
| ----------- | ---------------------------------------- |
| `--dry-run` | Show the plan and write nothing          |
| `--yes`     | Write without asking (for CI and agents) |

Without either flag, the command asks you to type `push`. When there's no terminal to ask (CI without `--yes`), it writes nothing. `release` takes `--dry-run` but not `--yes`: it writes without asking.

A release goes `ship`, then `submit-review`, then `go-live` once both stores have approved it, with `status` to follow it. space-elevator doesn't build, sign or upload builds: upload with `eas submit` or the store's own tools first.

## fetch

```sh
space-elevator fetch [app-dir]
```

Loads the local files, then lists the apps the App Store Connect key can see and the Play listings for `packageName`. A quick check that the credentials work.

## pull

```sh
space-elevator pull [app-dir]
```

Overwrites `stores/ios/metadata.json` and `stores/android/metadata.json` with the live listings. Run `git diff` afterwards to see what changed on the store since you last pulled.

## push

```sh
space-elevator push [app-dir] [--dry-run] [--yes]
```

Compares the local listings with the live ones, field by field, and writes the differences. On the App Store it writes to the editable version, and creates the localizations for any locale the store doesn't have yet. On Google Play it opens an edit, writes the listings and contact details, and commits it.

A field left out of the file is left alone on the store: `push` never deletes.

## upload

```sh
space-elevator upload [app-dir] [--dry-run] [--yes]
```

Uploads screenshots from `stores/<platform>/screenshots/<locale>/<device>/`, in filename order. A set whose files already match the live set (by checksum, in the same order) is skipped. The search results asset (`search-results`) goes into the app's asset library and is placed on the version, and is skipped the same way when the live one is already that file. See [screenshots](#files/screenshots) for the folders and device names.

On Google Play, don't save anything in Play Console while an upload runs, or Play discards the edit.

## release

```sh
space-elevator release [app-dir] [--dry-run]
```

Stages the next release. The version comes from `app.json` (`expo.version`), or a `build.zig.zon` named by `versionFile`, and `RELEASE_VERSION` overrides both.

- **App Store:** creates the version (or reuses or renames the editable one), attaches the processed build for that version if there is one, and writes What's New from each locale's `whatsNew`. Run it again once a build that was still processing is ready.
- **Google Play:** sets each locale's `whatsNew` as the release notes on the draft internal release, matched to `expo.android.versionCode` when `app.json` has one.

## ship

```sh
space-elevator ship [app-dir] [flags]
```

`release`, `push` and `upload` as one plan, confirmed once. In order: it creates or reuses the App Store version, writes the listing into it, waits for App Store Connect to process the build and attaches it, writes the Play listing and release notes, then uploads the screenshots that differ from live.

Before it writes anything, it checks that every What's New that names a version (say "Version 1.2.0: …") names the one being shipped, so last release's notes don't go out again. Each step re-reads the live state, so running it again after a failure, or after the wait for the build runs out, is safe.

| Flag                                     | Default | What                                                                                      |
| ---------------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `--dry-run`                              | off     | Show the plan and write nothing                                                           |
| `--yes`                                  | off     | Write without asking                                                                      |
| `--platform ios` or `--platform android` | both    | Ship one store only                                                                       |
| `--no-play-listing`                      | off     | Leave Play's listing alone (Play makes listing changes live as soon as they're committed) |
| `--no-screenshots`                       | off     | Leave screenshots alone                                                                   |
| `--wait-minutes <n>`                     | 45      | How long to wait for App Store Connect to process the build                               |

## submit-review

```sh
space-elevator submit-review [app-dir] [flags]
```

Sends the version `ship` staged to review. The version comes from the same place as `release`'s, and Play's versionCode from `expo.android.versionCode`.

- **App Store:** sets the version to release manually (`releaseType` `MANUAL`), so once approved it waits for `go-live`. Then it adds the version to the open review submission, or a new one, and submits it.
- **Google Play:** makes the uploaded versionCode (on the internal track, say, where `eas submit` puts it) the production release, with each locale's `whatsNew` as its notes, and commits. That sends it to review, along with any other change not yet reviewed; Play cancels a review that's already running and sends it all again. Without app.json's versionCode, it finds the release named for the version (EAS names them "87 (1.2.0)"). Turn on **Managed publishing** in Play Console, so an approved release waits for you instead of going out.

It refuses, sending nothing to either store, when a store isn't ready: no version or build, a build still processing or without its export compliance answer, What's New missing on an update or different from `metadata.json`, a stale What's New (as `ship` checks), the versionCode on no Play track, or another App Store submission already in review. A version already in review, or past it, is reported and left alone, so running it again is safe.

| Flag                                     | Default  | What                                                    |
| ---------------------------------------- | -------- | ------------------------------------------------------- |
| `--dry-run`                              | off      | Show the plan and send nothing                          |
| `--yes`                                  | off      | Send without asking                                     |
| `--platform ios` or `--platform android` | both     | One store only                                          |
| `--rollout <fraction>`                   | everyone | Play: a staged rollout to this fraction of users, `0.2` |

## status

```sh
space-elevator status [app-dir] [--platform ios|android] [--json]
```

Where the version stands on each store: not through review yet, rejected, approved and waiting to be released, live, or missing, with the store's own state. On the App Store it adds the release type and any phased release; on Google Play it reads the production track. `--json` prints the same for scripts.

## go-live

```sh
space-elevator go-live [app-dir] [flags]
```

Takes the approved version live, then waits until every store asked about reports it live. It refuses, releasing nothing, unless each store has approved it (or it's already live).

- **App Store:** sends the release request for a version waiting in Pending Developer Release. A phased release starts its 7 days; otherwise it goes to everyone.
- **Google Play:** Play's API can't publish a release held by managed publishing. Press **Publish changes** in Play Console's Publishing overview (or have a browser script press it); `go-live` waits until Play reports it published.

It exits non-zero if the wait runs out, naming the stores that weren't live yet.

| Flag                                     | Default | What                                              |
| ---------------------------------------- | ------- | ------------------------------------------------- |
| `--dry-run`                              | off     | Show what it would release, and release nothing   |
| `--yes`                                  | off     | Release without asking                            |
| `--platform ios` or `--platform android` | both    | One store only                                    |
| `--no-wait`                              | off     | Release and stop, without waiting until it's live |
| `--wait-minutes <n>`                     | 60      | How long to wait until it's live                  |

## screenshots

```sh
space-elevator screenshots [app-dir]
```

Counts the live screenshots per display type on the App Store (and the search results asset, when there is one), and the images per type on Google Play.

## reviews

```sh
space-elevator reviews [app-dir]
```

Recent reviews from both stores, newest first, with an average and a count of unanswered reviews of two stars or fewer. Each review shows its id, for `reply`.

Google Play's API returns only the last week or so of reviews with text. `--history-months` also reads Play's monthly report files from the reports bucket, which hold every review, and merges them with the API's. The bucket is `reportsBucket` in `stores/android/metadata.json`, read with the service account or with `gcloud auth application-default login`.

| Flag                   | Default                      | What                                                                |
| ---------------------- | ---------------------------- | ------------------------------------------------------------------- |
| `--json`               | off                          | Print the report as JSON, for scripts                               |
| `--apple-id <id>`      | `appId` in the app's files   | The App Store Connect app id; with it or `--package`, no app folder |
| `--package <name>`     | `packageName` in the files   | The Google Play package name                                        |
| `--reports-bucket <b>` | `reportsBucket` in the files | The Google Play reports bucket                                      |
| `--history-months <n>` | none                         | Also read the newest `n` monthly report files                       |
| `--limit <n>`          | 50 Apple, 100 Play           | At most this many reviews from each store's API                     |

With `--apple-id` or `--package`, the app folder isn't read, so a script can read every app on an account: list them with `apps`.

`--json` prints one object. Each source (`apple`, `play`, `playHistory`) is `{ "status": "ok", "reviews": [...] }`, `{ "status": "skipped", "reason": "..." }` (no credentials, no id, or report files not asked for) or `{ "status": "failed", "error": { "tag", "message", "status"?, "key"? } }`. A source that fails doesn't stop the others. `reviews` lists them all, newest first, with Play's two sources merged:

```json
{
	"apple": { "status": "ok", "reviews": [] },
	"play": {
		"status": "failed",
		"error": { "tag": "StoreApiError", "status": 404, "message": "HTTP 404" }
	},
	"playHistory": {
		"status": "skipped",
		"reason": "report files not requested"
	},
	"reviews": [
		{
			"store": "apple",
			"id": "00000000-0000-0000-0000-000000000000",
			"rating": 2,
			"title": "Crashes",
			"body": "It crashed on launch",
			"author": "sam",
			"territory": "USA",
			"createdAt": "2026-12-01T10:00:00-08:00",
			"hasResponse": false
		}
	]
}
```

In text mode a failed source sets a non-zero exit code; with `--json` the exit code is 0 and the failure is in the JSON.

## reply

```sh
space-elevator reply [app-dir] --store apple --review <id> --text "Thanks for letting us know…"
space-elevator reply --store google --package com.example.app --review <id> --file reply.txt
```

Posts a developer reply to one customer review: the review id comes from `reviews`. Both stores show the reply publicly, under the review. It prints the reply first and asks you to type `push`, like the other commands that write.

| Flag                      | What                                                                     |
| ------------------------- | ------------------------------------------------------------------------ |
| `--store <apple\|google>` | The store the review is on                                               |
| `--review <id>`           | The review id                                                            |
| `--text <reply>`          | The reply                                                                |
| `--file <path>`           | A file that holds the reply, in place of `--text`                        |
| `--package <name>`        | The Google Play package name (default: `packageName` in the app's files) |
| `--dry-run`               | Show the reply and send nothing                                          |
| `--yes`                   | Send without asking (for CI and agents)                                  |

An empty reply, and a Google Play reply over its 350-character limit, fail before anything is sent.

## apps

```sh
space-elevator apps [--json]
```

Lists every app the App Store Connect key can see: its app id (what `reviews --apple-id` takes), bundle id and name. With `--json`, an array of `{ "appleId", "bundleId", "name" }`.

## stats

```sh
space-elevator stats [app-dir]
```

Ratings and review history. The App Store part comes from its API. The Google Play part reads the reports bucket named by `reportsBucket` in `stores/android/metadata.json` (`pubsite_prod_<id>`, shown in Play Console under Download reports), with the service account or with `gcloud auth application-default login`.

## doctor

```sh
space-elevator doctor [app-dir]
```

Checks whether the service account and `gcloud` application-default credentials can read the Play reports bucket. Needs no store credentials.
