# Changelog

## Unreleased

- `go-live` releases a version that has passed review. It reads each store's review state (App Store Connect's `appVersionState`, Google Play's release lifecycle state) and refuses unless every store asked about has approved it. It releases the App Store version through the API. Google Play's API can't publish an approved release under managed publishing, so it names the Play Console step and waits (`--wait-minutes`) until Play reports it published. `--dry-run`, `--yes` and `--platform` work as for `ship`.
- The library exports `planGoLive`, `checkGoLive`, `releaseAppleVersion` and `waitForPlayPublished`; `AscClient` gains `releaseVersion` and `getPhasedRelease`, and `PlayClient` gains `listReleaseLifecycles`.
- Runs on Effect 4.1.6 and `@effect/platform-node` 4.1.6, down from 4.2.1, the version every Billie Co-op repo uses.

## 0.2.0

- `reviews --json` prints an app's reviews for scripts: each source (App Store, Google Play's API, Google Play's report files) as ok, skipped or failed, and every review merged, newest first.
- `reviews --history-months <n>` also reads Google Play's monthly report files, for reviews older than the API's last week.
- `reviews --apple-id` and `--package` read an app without its folder. Text output shows each review's id.
- `reply` posts a developer reply to a review on the App Store or Google Play, after showing it.
- `apps` lists the apps on App Store Connect with their app ids.
- The agent skill covers reading and replying to reviews.

## 0.1.0

- First release as `@billie-coop/space-elevator`, on Effect 4.2.
