# Changelog

## Unreleased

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
