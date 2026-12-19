# Changelog

## 0.5.0 (2026-12-19)

- `upload` (and `ship`) upload the App Store search results asset, the image iOS 27 shows in Search: put one 3840 × 2560 image per locale in `stores/ios/screenshots/<locale>/search-results/`. It goes into the app's asset library and is placed on the version, so App Review sees it with the version. `screenshots` counts it.

## 0.4.0 (2026-12-12)

- New commands for the steps after `ship`: `submit-review` sends the staged version to review (the App Store version set to release manually; on Google Play the uploaded versionCode becomes the production release, full or staged with `--rollout`) and refuses, sending nothing, when the build or listing isn't ready. `status` shows where the version stands with each store's review (`--json` for scripts). `go-live` releases the approved App Store version and waits until it's live on both stores; Google Play's API can't publish a release held by managed publishing, so Publish changes stays in Play Console and `go-live` waits for it. The library adds `planAppleSubmitReview`, `planPlaySubmitReview`, `submitAppleForReview`, `submitPlayForReview` and the `NotReadyForReview` error; `AscClient` and `PlayClient` gain the calls they use.

---

_Releases above this line come from charlotte; those below are from before it, as they were._

## 0.3.0

- Runs on Effect 4.1.6 and `@effect/platform-node` 4.1.6, down from 4.2.1, the version every Billie Co-op repo uses.
- Library pieces for taking an approved version live, with no command of their own, so you can build your own: `readAppleReleaseState` and `readPlayReleaseState` (approved, live, not reviewed, rejected or missing, plus the store's own state), `releaseApprovedAppleVersion`, and `waitUntilLive`. Google Play's API can read a release's review state but can't publish an approved release under managed publishing: that stays Publish changes in Play Console. The docs' Library page has a `go-live` example.
- `AscClient` gains `releaseVersion` and `getPhasedRelease`, and reads `appVersionState` and `releaseType`. `PlayClient` gains `listReleaseLifecycles`. New errors: `VersionNotApproved`, `LiveWaitTimeout`.
- A support chart, in the package README and on the docs site's Store support page, shows what space-elevator does on each store. It's generated from `apps/website/src/support.ts` by `bun run support`.

## 0.2.0

- `reviews --json` prints an app's reviews for scripts: each source (App Store, Google Play's API, Google Play's report files) as ok, skipped or failed, and every review merged, newest first.
- `reviews --history-months <n>` also reads Google Play's monthly report files, for reviews older than the API's last week.
- `reviews --apple-id` and `--package` read an app without its folder. Text output shows each review's id.
- `reply` posts a developer reply to a review on the App Store or Google Play, after showing it.
- `apps` lists the apps on App Store Connect with their app ids.
- The agent skill covers reading and replying to reviews.

## 0.1.0

- First release as `@billie-coop/space-elevator`, on Effect 4.2.
