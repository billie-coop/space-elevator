# Listing files

Each app keeps its listings in JSON files under `stores/`, next to its code. The files are the source: `push` makes the stores match them, and `pull` writes them from the stores.

```
my-app/
  app.json                                    the version, for Expo apps
  stores/
    ios/metadata.json
    ios/screenshots/<locale>/<device>/*.png
    android/metadata.json
    android/screenshots/<locale>/<device>/*.png
```

- Field lengths are checked when the files load, so an over-long subtitle fails before anything is sent.
- A field left out of the file is left alone on the store; `push` never deletes.
- Either platform's folder may be missing, and that store is skipped.

The repo's [`examples/my-app`](https://github.com/billie-coop/space-elevator/tree/main/examples/my-app) has a filled-in pair.

## App Store: ios/metadata.json

```json
{
	"bundleId": "com.example.myapp",
	"primaryCategory": "PRODUCTIVITY",
	"copyright": "2026 Example Co.",
	"locales": {
		"en-US": {
			"name": "My App",
			"subtitle": "Lists that keep up",
			"description": "My App keeps your lists in step across your devices.",
			"keywords": "lists,notes,tasks",
			"whatsNew": "Version 1.0.0: first release.",
			"supportUrl": "https://example.com/support",
			"privacyPolicyUrl": "https://example.com/privacy"
		}
	}
}
```

| Field                                  | What                                                                                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bundleId`                             | Required. The app's bundle ID                                                                                                                                                        |
| `appId`                                | The numeric App Store Connect app ID. `pull` fills it in                                                                                                                             |
| `primaryCategory`, `secondaryCategory` | Category IDs, such as `PRODUCTIVITY`                                                                                                                                                 |
| `copyright`                            | The version's copyright line                                                                                                                                                         |
| `versionFile`                          | A `build.zig.zon` to read the version from, for apps that aren't Expo apps                                                                                                           |
| `review`                               | App Review contact and demo account: `contactFirstName`, `contactLastName`, `contactPhone`, `contactEmail`, `demoAccountRequired`, `demoAccountName`, `demoAccountPassword`, `notes` |
| `contentRights`                        | `USES_THIRD_PARTY_CONTENT` or `DOES_NOT_USE_THIRD_PARTY_CONTENT`                                                                                                                     |
| `price`                                | `{ "baseTerritory": "USA", "customerPrice": "0.00" }`. Apple prices the other territories from it                                                                                    |
| `availability`                         | `{ "territories": "all" or ["USA", "CAN"], "availableInNewTerritories": true }`                                                                                                      |
| `ageRating`                            | The age-rating questionnaire, by Apple's field names. Levels are `NONE`, `INFREQUENT` or `FREQUENT`; the yes-or-no questions are `true` or `false`                                   |
| `screenshots`                          | Where each locale's screenshots are, when they aren't in the usual folders. See [screenshots](#files/screenshots)                                                                    |
| `locales`                              | Required. The listing per locale, below                                                                                                                                              |

Each locale in `locales`:

| Field                                   | Limit          | What                                        |
| --------------------------------------- | -------------- | ------------------------------------------- |
| `name`                                  | 30, required   | App name                                    |
| `subtitle`                              | 30             | Subtitle                                    |
| `description`                           | 4000, required | Description                                 |
| `keywords`                              | 100            | Comma-separated keywords                    |
| `promotionalText`                       | 170            | Promotional text                            |
| `whatsNew`                              | 4000           | What's New, written by `release` and `ship` |
| `marketingUrl`, `supportUrl`            |                | URLs                                        |
| `privacyPolicyUrl`, `privacyPolicyText` |                | Privacy policy                              |

A demo account password in `review` is a secret: keep it out of a public repo.

## Google Play: android/metadata.json

```json
{
	"packageName": "com.example.myapp",
	"defaultLanguage": "en-US",
	"contactEmail": "support@example.com",
	"contactWebsite": "https://example.com",
	"locales": {
		"en-US": {
			"title": "My App",
			"shortDescription": "Lists that keep up across your devices.",
			"fullDescription": "My App keeps your lists in step across your devices.",
			"whatsNew": "Version 1.0.0: first release."
		}
	}
}
```

| Field                                            | What                                                                                         |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `packageName`                                    | Required. The app's package name                                                             |
| `category`                                       | The app's category, as `pull` found it. `push` doesn't write it                              |
| `defaultLanguage`                                | The listing's default language                                                               |
| `contactEmail`, `contactWebsite`, `contactPhone` | Store listing contact details                                                                |
| `reportsBucket`                                  | The `pubsite_prod_<id>` bucket of Play's reports, for `stats` and `reviews --history-months` |
| `screenshots`                                    | Where each locale's images are, when they aren't in the usual folders                        |
| `locales`                                        | Required. The listing per language, below                                                    |

Each language in `locales`:

| Field              | Limit          | What                                           |
| ------------------ | -------------- | ---------------------------------------------- |
| `title`            | 30, required   | App name                                       |
| `shortDescription` | 80, required   | Short description                              |
| `fullDescription`  | 4000, required | Full description                               |
| `video`            |                | A YouTube URL                                  |
| `whatsNew`         | 500            | Release notes, written by `release` and `ship` |

## Screenshots

Screenshots live in a folder per locale and device, and upload in filename order:

```
stores/ios/screenshots/en-US/iphone-6.9/01-home.png
stores/ios/screenshots/en-US/iphone-6.9/02-detail.png
stores/android/screenshots/en-US/phone/01-home.png
stores/android/screenshots/en-US/feature-graphic/feature.png
```

`search-results` holds the App Store's search results asset: the one landscape image iOS 27 shows in Search in place of your screenshots. It's one PNG or JPEG per locale, 3:2 with no alpha channel: 3840 × 2560 is best, and Apple takes down to 1920 × 1280. `upload` puts it in the app's asset library and places it on the version's localization, so App Review sees it with the version; there's nothing to submit separately. A locale with no `search-results` folder is left as it is.

When your screenshot tool writes somewhere else, point at it with `screenshots` in `metadata.json`, by locale and device, as paths from the app folder:

```json
"screenshots": {
  "en-US": { "iphone-6.9": "build/screenshots/en-US/iphone" }
}
```

The device folder names:

| Device            | Store       | Size (portrait)                                            |
| ----------------- | ----------- | ---------------------------------------------------------- |
| `iphone-6.9`      | App Store   | 1290 × 2796                                                |
| `iphone-6.5`      | App Store   | 1284 × 2778                                                |
| `iphone-5.5`      | App Store   | 1242 × 2208                                                |
| `iphone-duo`      | App Store   | 1398 × 2034 (cover) and 2007 × 2853 (inner), either way up |
| `ipad-13`         | App Store   | 2064 × 2752                                                |
| `ipad-12.9`       | App Store   | 2048 × 2732                                                |
| `watch-ultra`     | App Store   | 410 × 502 or 422 × 514                                     |
| `watch-series-10` | App Store   | 416 × 496 or 374 × 446                                     |
| `watch-series-7`  | App Store   | 396 × 484 or 352 × 430                                     |
| `watch-series-4`  | App Store   | 368 × 448 or 324 × 394                                     |
| `watch-series-3`  | App Store   | 312 × 390 or 272 × 340                                     |
| `search-results`  | App Store   | 3840 × 2560 (landscape), one image                         |
| `phone`           | Google Play | any                                                        |
| `tablet-7`        | Google Play | any                                                        |
| `tablet-10`       | Google Play | any                                                        |
| `feature-graphic` | Google Play | 1024 × 500                                                 |

## The version

`release` and `ship` need the version they're releasing. They read it from, in order:

1. `RELEASE_VERSION`, when it's set.
2. The `.version` in the `build.zig.zon` named by `versionFile`.
3. `expo.version` in `app.json`.

On Google Play, `expo.android.versionCode` in `app.json`, when it's there, picks which draft release gets the notes.
