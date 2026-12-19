# Store support

What space-elevator does on the App Store and Google Play, area by area. Where it says ❌, use App Store Connect or Play Console. The [Library](#library) page covers the pieces marked "library".

<!-- support-chart:start (generated: edit apps/website/src/support.ts, then run `bun run support`) -->

✅ space-elevator does it · ❌ it doesn't yet: use the store's console · — the store has no such thing

## Listing text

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

## App details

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

## Screenshots, media and marketing assets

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

## App Review

| Feature                   | App Store                | Google Play                   |
| ------------------------- | ------------------------ | ----------------------------- |
| Review notes              | ✅ `review.notes`        | —                             |
| Review contact            | ✅ `review.contact*`     | —                             |
| Demo account / app access | ✅ `review.demoAccount*` | ❌ App access in Play Console |
| Submit for review         | ✅ `submit-review`       | ✅ `submit-review`            |
| Messages with App Review  | ❌                       | —                             |

## Versions, builds and releases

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

## Reviews and ratings

| Feature                | App Store             | Google Play                                |
| ---------------------- | --------------------- | ------------------------------------------ |
| Read customer reviews  | ✅ `reviews`          | ✅ `reviews`; older ones from report files |
| Reply to a review      | ✅ `reply`            | ✅ `reply`                                 |
| Average of all ratings | ❌ not in Apple's API | ✅ `stats`, from report files              |

## Other

| Feature                            | App Store | Google Play |
| ---------------------------------- | --------- | ----------- |
| In-app purchases and subscriptions | ❌        | ❌          |
| Testers and test groups            | ❌        | ❌          |
| Analytics                          | ❌        | ❌          |
| Mac App Store apps                 | ❌        | —           |

<!-- support-chart:end -->
