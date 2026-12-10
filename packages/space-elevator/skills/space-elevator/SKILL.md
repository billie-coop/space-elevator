---
name: space-elevator
description: App Store Connect and Google Play Console work from the command line with space-elevator, instead of driving a browser. Store listings and metadata (name, subtitle, description, keywords, promotional text, URLs, categories, copyright), screenshots, App Review notes and contact details, demo account, What's New and Play release notes, price, availability, age rating, content rights, creating the next App Store version and attaching the build, staging a release up to Submit for Review, releasing a version once both stores have approved it, and reading and replying to customer reviews and ratings. Use whenever a task mentions App Store Connect, Play Console, a store listing, store metadata, store screenshots, review notes, What's New, release notes, a new store version, submitting for review, releasing an approved version, app reviews, ratings or replying to a review, before opening the console in a browser.
---

# Store work with space-elevator

space-elevator keeps an app's App Store and Google Play listings in JSON files next to its code, and writes them to the stores through their APIs, with a diff before every write. If a task changes something space-elevator covers, change the file and push it. Don't type it into App Store Connect or Play Console, even when a console tab is already open. The next push from the files overwrites anything typed in a console, so an edit made there is lost unless the file says the same thing.

Use the browser only for what's under "What it doesn't cover" below.

## Find the app's setup

- The files: `stores/ios/metadata.json` and `stores/android/metadata.json` in the app's folder. Screenshots go in `stores/{ios,android}/screenshots/<locale>/<device>/`, unless a `screenshots` map in `metadata.json` points elsewhere.
- How to run it: look for a script in the repo first, often named `store` in the app's `package.json`. It usually supplies the credentials (for example from a secrets manager) and runs `space-elevator`. Use the script rather than calling the binary with your own environment.
- With no script, run `npx @billie-coop/space-elevator <command> <app-folder>`, with these set: `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_PRIVATE_KEY`, `GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL` and `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`. Never print them or put them in messages.

## What it covers

| Task                                                                                                                                                    | How                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Listing text: name, subtitle, description, keywords, promotional text, marketing, support and privacy URLs, Play's short and full description and video | Edit `locales.<locale>` in `metadata.json`, then `push`                                                                     |
| App Review information: notes, contact name, phone and email, demo account                                                                              | `review` in `stores/ios/metadata.json`, then `push`                                                                         |
| App Store categories, copyright, price, availability (territories), age rating, content rights; Play contact details and default language               | The top-level fields in `metadata.json`, then `push`                                                                        |
| Screenshots                                                                                                                                             | Put the images in the screenshot folders, then `upload`. It sends only the sets that differ from what's live                |
| What's New (App Store) and release notes (Play)                                                                                                         | `whatsNew` per locale, then `release` (or `ship`)                                                                           |
| The next App Store version, with its build attached                                                                                                     | `release`. `ship` does `release`, `push` and `upload` as one plan, and waits for the build to finish processing             |
| Releasing a version both stores have approved (App Store Pending Developer Release, Play "ready to publish")                                            | `go-live`, after the person's go (below)                                                                                    |
| What's live now                                                                                                                                         | `pull` (writes it into the files; check `git diff`), `fetch`, `screenshots`                                                 |
| Reviews and ratings                                                                                                                                     | `reviews` (each review with its id; `--history-months 2` for Play reviews older than a week; `--json` for scripts), `stats` |
| Replying to a review                                                                                                                                    | `reply --store apple\|google --review <id> --text "…"`, after the person's go (below)                                       |
| Which apps the account has                                                                                                                              | `apps`                                                                                                                      |

Field lengths are checked when the files load, so an over-long subtitle fails before anything is sent. A field left out of a file is left alone on the store: push never deletes.

## How to write

1. Edit the files on a branch, the way the repo makes changes.
2. Run the write with `--dry-run` (`push`, `upload`, `release` and `ship` all take it). It prints a field-by-field plan and writes nothing. Check the plan shows only what the task meant to change. If it shows more, the store has drifted from the files: run `pull` and sort out the difference before writing.
3. Show the person you work for the plan and get their go before the real write. A repo or runbook may settle this already; follow it.
4. Write: the same command without `--dry-run`. It asks you to type `push`; `--yes` skips the question once you have the go. `release` doesn't ask, so its dry run is the only check before it writes.
5. Afterwards, `pull` should leave `git diff` empty for the fields you pushed.

## Releasing an approved version

`go-live` makes a version available to users, which can't be undone from here. Run `go-live --dry-run` first: it prints each store's review state and refuses unless both have passed review (or the one `--platform` names). Show the person you work for the result and get their go, then run `go-live --yes`. It releases the App Store version through the API. Google Play has no API call for publishing an approved release: `go-live` prints the step (Publish changes in Play Console's Publishing overview) and waits, up to `--wait-minutes`, until Play reports it published. That click is the person's, or a browser script's, not space-elevator's. Running `go-live` again once both are out does nothing.

## Replying to reviews

A reply is public, under the review, and can't be taken back from here. Draft it, show the person you work for the exact text and the review it answers, and send it only with their go: `reply --dry-run` first, then `reply --yes`. Google Play takes at most 350 characters. `reply` takes `--file` for longer or multi-line text.

## What it doesn't cover: the console, in a browser

- The final Submit for Review (or Add for Review) button. space-elevator stops just before it.
- Publish changes in Play Console's Publishing overview, which `go-live` waits for (Play's API can't do it).
- Messages to App Review: replying to a rejection in App Review's thread, and attaching a screen recording.
- App Privacy (Apple's privacy labels), and Play's category, Data safety form and content rating questionnaire.
- In-app purchases and subscriptions, TestFlight, custom product pages and custom store listings, In-App Events, analytics, agreements, tax and banking, and creating a new app record.
- Mac App Store apps.
- Building, signing and uploading builds (that's the build tool's job, such as EAS or Xcode).

For these, use the browser setup you have, for example the `agent-chrome` skill. When a console task sits next to a covered one (a rejection asks for new review notes and a reply), put the review notes in the file and push them, and use the console only for the reply.
