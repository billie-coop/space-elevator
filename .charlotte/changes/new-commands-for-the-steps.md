---
space-elevator: minor
---

New commands for the steps after `ship`: `submit-review` sends the staged version to review (the App Store version set to release manually; on Google Play the uploaded versionCode becomes the production release, full or staged with `--rollout`) and refuses, sending nothing, when the build or listing isn't ready. `status` shows where the version stands with each store's review (`--json` for scripts). `go-live` releases the approved App Store version and waits until it's live on both stores; Google Play's API can't publish a release held by managed publishing, so Publish changes stays in Play Console and `go-live` waits for it. The library adds `planAppleSubmitReview`, `planPlaySubmitReview`, `submitAppleForReview`, `submitPlayForReview` and the `NotReadyForReview` error; `AscClient` and `PlayClient` gain the calls they use.
