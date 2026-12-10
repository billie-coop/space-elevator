# Commands

```sh
space-elevator <command> [app-dir] [flags]
```

`app-dir` is the folder that holds `stores/`, and defaults to the current folder. `space-elevator --help` and `space-elevator <command> --help` list the same flags as this page.

Every command but `doctor` needs at least one store's [credentials](#getting-started/credentials).

| Command                                | Writes      | What                                                            |
| -------------------------------------- | ----------- | --------------------------------------------------------------- |
| [`fetch`](#commands/fetch)             | nothing     | Check the credentials and list what each store has              |
| [`pull`](#commands/pull)               | local files | Overwrite `stores/*/metadata.json` with the live listings       |
| [`push`](#commands/push)               | stores      | Write the local listings to both stores, after a diff           |
| [`upload`](#commands/upload)           | stores      | Upload the screenshots that differ from live                    |
| [`release`](#commands/release)         | stores      | Stage the next release: version, build and What's New           |
| [`ship`](#commands/ship)               | stores      | `release`, `push`, wait for the build and `upload`, as one plan |
| [`go-live`](#commands/go-live)         | stores      | Release a version once both stores have approved it             |
| [`screenshots`](#commands/screenshots) | nothing     | Count the live screenshots on each store                        |
| [`reviews`](#commands/reviews)         | nothing     | Recent reviews from both stores, as text or JSON                |
| [`reply`](#commands/reply)             | stores      | Reply to a customer review, after showing the reply             |
| [`apps`](#commands/apps)               | nothing     | List the apps on App Store Connect, with their app ids          |
| [`stats`](#commands/stats)             | nothing     | Ratings and review history                                      |
| [`doctor`](#commands/doctor)           | nothing     | Check access to the Play reports bucket                         |

## Writing safely

The commands that write to a store (`push`, `upload`, `release`, `ship`, `go-live` and `reply`) show their plan before they write.

| Flag        | What                                     |
| ----------- | ---------------------------------------- |
| `--dry-run` | Show the plan and write nothing          |
| `--yes`     | Write without asking (for CI and agents) |

Without either flag, the command asks you to type `push`. When there's no terminal to ask (CI without `--yes`), it writes nothing. `release` takes `--dry-run` but not `--yes`: it writes without asking.

space-elevator stops before Submit for Review. Submitting stays a step you take in App Store Connect and Play Console. It doesn't build, sign or upload builds either. Once both stores have approved a version, `go-live` releases it.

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

Uploads screenshots from `stores/<platform>/screenshots/<locale>/<device>/`, in filename order. A set whose files already match the live set (by checksum, in the same order) is skipped. See [screenshots](#files/screenshots) for the folders and device names.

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

## go-live

```sh
space-elevator go-live [app-dir] [flags]
```

Releases a version that has passed review, so it goes out on both stores at about the same time. The version comes from the same place as for `release`. It reads where each store stands with that version, prints it, and refuses, releasing nothing, unless every store it's asked about has passed review.

- **App Store:** the version needs **Manually release this version** (`releaseType` `MANUAL`), so that after approval it waits in Pending Developer Release. `go-live` then sends App Store Connect's release request. If the version has a phased release, releasing it starts the 7 days; otherwise it goes to everyone.
- **Google Play:** turn on **Managed publishing** in Play Console, so an approved release waits as "ready to publish". `go-live` reads the release's review state from the production track (matched to `expo.android.versionCode` when `app.json` has one, else to the version in the release name). Play's API has no call that publishes an approved release, so `go-live` names the step, **Publish changes** in Play Console's Publishing overview, and waits until Play reports the release published.

| Status Apple / Play                                    | What `go-live` does                   |
| ------------------------------------------------------ | ------------------------------------- |
| `PENDING_DEVELOPER_RELEASE` / `APPROVED_NOT_PUBLISHED` | Releases it                           |
| Released (or releasing on its own) / `PUBLISHED`       | Nothing: already out                  |
| In review, waiting, rejected, or no such version       | Refuses; nothing is released anywhere |
| No credentials for a store it's asked about            | Refuses: it can't check that store    |

Once both stores show the version released, it prints that and does nothing, so running it again is safe.

| Flag                                     | Default | What                                                                             |
| ---------------------------------------- | ------- | -------------------------------------------------------------------------------- |
| `--dry-run`                              | off     | Show each store's state and the plan, and release nothing                        |
| `--yes`                                  | off     | Release without asking                                                           |
| `--platform ios` or `--platform android` | both    | Release on one store only                                                        |
| `--wait-minutes <n>`                     | 30      | How long to wait for Google Play to report the release published (0: don't wait) |

## screenshots

```sh
space-elevator screenshots [app-dir]
```

Counts the live screenshots per display type on the App Store, and the images per type on Google Play.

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
  "playHistory": { "status": "skipped", "reason": "report files not requested" },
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
