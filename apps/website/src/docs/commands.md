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
| [`screenshots`](#commands/screenshots) | nothing     | Count the live screenshots on each store                        |
| [`reviews`](#commands/reviews)         | nothing     | Recent reviews from both stores                                 |
| [`stats`](#commands/stats)             | nothing     | Ratings and review history                                      |
| [`doctor`](#commands/doctor)           | nothing     | Check access to the Play reports bucket                         |

## Writing safely

The commands that write to a store (`push`, `upload`, `release` and `ship`) show their plan before they write.

| Flag        | What                                     |
| ----------- | ---------------------------------------- |
| `--dry-run` | Show the plan and write nothing          |
| `--yes`     | Write without asking (for CI and agents) |

Without either flag, the command asks you to type `push`. When there's no terminal to ask (CI without `--yes`), it writes nothing. `release` takes `--dry-run` but not `--yes`: it writes without asking.

space-elevator stops before Submit for Review. Submitting stays a step you take in App Store Connect and Play Console. It doesn't build, sign or upload builds either.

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

## screenshots

```sh
space-elevator screenshots [app-dir]
```

Counts the live screenshots per display type on the App Store, and the images per type on Google Play.

## reviews

```sh
space-elevator reviews [app-dir]
```

Recent reviews from both stores, newest first, with an average and a count of unanswered reviews of two stars or fewer. Google Play's API returns only the last week or so of reviews with text; `stats` reads further back.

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
