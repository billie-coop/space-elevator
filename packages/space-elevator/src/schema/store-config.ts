import { Schema } from "effect";

/**
 * Source of truth = per-app, per-platform JSON under `<app>/stores/`:
 *
 *   stores/ios/metadata.json       → AppleStoreConfig
 *   stores/android/metadata.json   → PlayStoreConfig
 *   stores/{ios,android}/screenshots/<locale>/<deviceFamily>/*.png
 *
 * The app owns the data; this package owns the schema + tooling. Per-store field
 * limits are enforced at decode time, so an over-long value fails validation
 * here rather than at the store.
 */

const bounded = (max: number, label: string) =>
	Schema.String.check(
		Schema.isMaxLength(max, {
			message: `${label} must be ≤ ${max} characters`,
		}),
	);

// ---------------------------------------------------------------------------
// Per-locale text metadata
// ---------------------------------------------------------------------------

/** Apple App Store Connect localization. Limits per Apple's listing rules. */
export const AppleListing = Schema.Struct({
	name: bounded(30, "Apple app name"),
	subtitle: Schema.optional(bounded(30, "Apple subtitle")),
	description: bounded(4000, "Apple description"),
	keywords: Schema.optional(bounded(100, "Apple keywords")),
	promotionalText: Schema.optional(bounded(170, "Apple promotional text")),
	whatsNew: Schema.optional(bounded(4000, "Apple what’s-new")),
	marketingUrl: Schema.optional(Schema.String),
	supportUrl: Schema.optional(Schema.String),
	// App-level but localized (appInfoLocalizations):
	privacyPolicyUrl: Schema.optional(Schema.String),
	privacyPolicyText: Schema.optional(Schema.String),
});
export type AppleListing = Schema.Schema.Type<typeof AppleListing>;

/** App Review contact + demo-account info (appStoreReviewDetail). */
export const AppleReviewDetail = Schema.Struct({
	contactFirstName: Schema.optional(Schema.String),
	contactLastName: Schema.optional(Schema.String),
	contactPhone: Schema.optional(Schema.String),
	contactEmail: Schema.optional(Schema.String),
	demoAccountRequired: Schema.optional(Schema.Boolean),
	demoAccountName: Schema.optional(Schema.String),
	demoAccountPassword: Schema.optional(Schema.String),
	notes: Schema.optional(Schema.String),
});
export type AppleReviewDetail = Schema.Schema.Type<typeof AppleReviewDetail>;

/** How often content appears, per the age-rating questionnaire. The *_OR_MILD pair is Apple's older wording. */
const AgeLevel = Schema.optional(
	Schema.Literals([
		"NONE",
		"INFREQUENT",
		"FREQUENT",
		"INFREQUENT_OR_MILD",
		"FREQUENT_OR_INTENSE",
	]),
);
const AgeYesNo = Schema.optional(Schema.Boolean);

/**
 * The age-rating questionnaire (ageRatingDeclarations), by Apple's field
 * names. The overrides and the Korea classification are left to the console.
 */
export const AppleAgeRating = Schema.Struct({
	alcoholTobaccoOrDrugUseOrReferences: AgeLevel,
	contests: AgeLevel,
	gamblingSimulated: AgeLevel,
	gunsOrOtherWeapons: AgeLevel,
	horrorOrFearThemes: AgeLevel,
	matureOrSuggestiveThemes: AgeLevel,
	medicalOrTreatmentInformation: AgeLevel,
	profanityOrCrudeHumor: AgeLevel,
	sexualContentGraphicAndNudity: AgeLevel,
	sexualContentOrNudity: AgeLevel,
	violenceCartoonOrFantasy: AgeLevel,
	violenceRealistic: AgeLevel,
	violenceRealisticProlongedGraphicOrSadistic: AgeLevel,
	advertising: AgeYesNo,
	ageAssurance: AgeYesNo,
	datingAndRelationships: AgeYesNo,
	gambling: AgeYesNo,
	healthOrWellnessTopics: AgeYesNo,
	lootBox: AgeYesNo,
	messagingAndChat: AgeYesNo,
	parentalControls: AgeYesNo,
	sharedLocation: AgeYesNo,
	socialMedia: AgeYesNo,
	socialMediaAgeRestricted: AgeYesNo,
	unrestrictedWebAccess: AgeYesNo,
	userGeneratedContent: AgeYesNo,
});
export type AppleAgeRating = Schema.Schema.Type<typeof AppleAgeRating>;

/** The app's price in its base territory; Apple sets the other territories from it. */
export const ApplePrice = Schema.Struct({
	/** Territory code, e.g. `USA`. */
	baseTerritory: Schema.String,
	/** The customer price as App Store Connect lists it, e.g. `1.99`, or `0.00` for free. */
	customerPrice: Schema.String.check(
		Schema.isPattern(/^\d+\.\d{2}$/, { message: "customerPrice is like 1.99" }),
	),
});
export type ApplePrice = Schema.Schema.Type<typeof ApplePrice>;

/** Where the app is sold. */
export const AppleAvailability = Schema.Struct({
	/** `all`, or the territory codes to sell in (every other one is off). */
	territories: Schema.Union([
		Schema.Literal("all"),
		Schema.Array(Schema.String),
	]),
	/** Whether territories Apple adds later start selling the app. */
	availableInNewTerritories: Schema.Boolean,
});
export type AppleAvailability = Schema.Schema.Type<typeof AppleAvailability>;

/** Google Play listing (`edits.listings`). Limits per Play's listing rules. */
export const PlayListing = Schema.Struct({
	title: bounded(30, "Play title"),
	shortDescription: bounded(80, "Play short description"),
	fullDescription: bounded(4000, "Play full description"),
	video: Schema.optional(Schema.String),
	/**
	 * Release notes ("what's new") for the next release, per Play's 500-char
	 * limit. Not part of the listing endpoint — applied to a track release by
	 * `space-elevator release`. Mirrors {@link AppleListing.whatsNew} on the iOS side.
	 */
	whatsNew: Schema.optional(bounded(500, "Play release notes")),
});
export type PlayListing = Schema.Schema.Type<typeof PlayListing>;

// ---------------------------------------------------------------------------
// Per-platform config files
// ---------------------------------------------------------------------------

/**
 * Where a locale's screenshots actually live, per device family, as paths
 * relative to the app dir.
 *
 * The convention is `stores/<platform>/screenshots/<locale>/<family>/` and the
 * uploader falls back to it. This override exists because the generators came
 * first and each writes somewhere of its own (say `store/screenshots/appstore-6.9`
 * per output target, or a test-flow folder). Pointing
 * at those beats moving generated PNGs under `stores/`, which the .gitignore
 * negations would otherwise start tracking.
 */
export const ScreenshotSources = Schema.Record(
	Schema.String, // locale
	Schema.Record(Schema.String, Schema.String), // family → dir
);
export type ScreenshotSources = Schema.Schema.Type<typeof ScreenshotSources>;

/** The package's own `.version = "x.y.z"` in a `build.zig.zon`; the first match wins. */
export const ZON_VERSION_PATTERN = /^\s*\.version\s*=\s*"([^"]+)"/m;

/** `stores/ios/metadata.json` */
export const AppleStoreConfig = Schema.Struct({
	bundleId: Schema.String,
	/** Numeric ASC app id; filled in by `pull`, optional on the way in. */
	appId: Schema.optional(Schema.String),
	primaryCategory: Schema.optional(Schema.String),
	secondaryCategory: Schema.optional(Schema.String),
	copyright: Schema.optional(Schema.String),
	/**
	 * Where the app's marketing version lives when it is not `app.json`
	 * `expo.version`: a `build.zig.zon` path relative to the app dir, read with
	 * {@link ZON_VERSION_PATTERN}. `RELEASE_VERSION` still overrides it.
	 */
	versionFile: Schema.optional(
		Schema.String.check(
			Schema.isEndingWith(".zig.zon", {
				message: "versionFile must be a .zig.zon file",
			}),
		),
	),
	review: Schema.optional(AppleReviewDetail),
	/** Whether the app shows third-party content; `USES_THIRD_PARTY_CONTENT` also confirms the rights to it. */
	contentRights: Schema.optional(
		Schema.Literals([
			"USES_THIRD_PARTY_CONTENT",
			"DOES_NOT_USE_THIRD_PARTY_CONTENT",
		]),
	),
	price: Schema.optional(ApplePrice),
	availability: Schema.optional(AppleAvailability),
	ageRating: Schema.optional(AppleAgeRating),
	screenshots: Schema.optional(ScreenshotSources),
	locales: Schema.Record(Schema.String, AppleListing),
});
export type AppleStoreConfig = Schema.Schema.Type<typeof AppleStoreConfig>;

/** `stores/android/metadata.json` */
export const PlayStoreConfig = Schema.Struct({
	packageName: Schema.String,
	category: Schema.optional(Schema.String),
	/** `pubsite_prod_<id>` GCS bucket holding the account's bulk reports (ratings/reviews). */
	reportsBucket: Schema.optional(Schema.String),
	defaultLanguage: Schema.optional(Schema.String),
	contactEmail: Schema.optional(Schema.String),
	contactWebsite: Schema.optional(Schema.String),
	contactPhone: Schema.optional(Schema.String),
	screenshots: Schema.optional(ScreenshotSources),
	locales: Schema.Record(Schema.String, PlayListing),
});
export type PlayStoreConfig = Schema.Schema.Type<typeof PlayStoreConfig>;

/** A loaded app store workspace (`<app>/stores/`), either platform optional. */
export interface StoreWorkspace {
	readonly root: string;
	readonly ios?: AppleStoreConfig;
	readonly android?: PlayStoreConfig;
}

// ---------------------------------------------------------------------------
// Screenshots — device families (store knowledge owned by the package)
// ---------------------------------------------------------------------------

/**
 * Canonical device families + the pixel sizes a store accepts for them, in
 * portrait unless the slot is landscape; empty `sizes` means the store has no
 * single fixed size. `feature-graphic` is Play's 1024×500 banner and
 * `search-results` is Apple's 3840×2560 search results asset, each modeled as a
 * family so it flows the same way.
 *
 * `storeType` is the identifier the store's own API uses: Apple's
 * `screenshotDisplayType` on an appScreenshotSet (or, for an
 * {@link APPLE_PLACEMENT_FAMILIES} family, the asset library `placementType`),
 * Play's image type in the `edits.images` path. Apple's enum is coarser than the device list — one
 * display type covers a size class, which is why 6.7" and 6.9" share
 * APP_IPHONE_67. Each Apple Watch display type takes either case size of its
 * generation (e.g. Ultra's 49 mm 410×502 or 422×514).
 */
export const DEVICE_FAMILIES = {
	// Apple
	"iphone-6.9": {
		platform: "ios",
		label: 'iPhone 6.9"',
		sizes: [{ width: 1290, height: 2796 }],
		storeType: "APP_IPHONE_67",
	},
	"iphone-6.5": {
		platform: "ios",
		label: 'iPhone 6.5"',
		sizes: [{ width: 1284, height: 2778 }],
		storeType: "APP_IPHONE_65",
	},
	"iphone-5.5": {
		platform: "ios",
		label: 'iPhone 5.5"',
		sizes: [{ width: 1242, height: 2208 }],
		storeType: "APP_IPHONE_55",
	},
	// One set holds both displays: the cover (1398x2034) and the inner (2007x2853), either
	// way up. APP_IPHONE_DUO is live in the API but not yet in Apple's published enum.
	"iphone-duo": {
		platform: "ios",
		label: "iPhone Duo",
		sizes: [
			{ width: 1398, height: 2034 },
			{ width: 2034, height: 1398 },
			{ width: 2007, height: 2853 },
			{ width: 2853, height: 2007 },
		],
		storeType: "APP_IPHONE_DUO",
	},
	"ipad-13": {
		platform: "ios",
		label: 'iPad 13"',
		sizes: [{ width: 2064, height: 2752 }],
		storeType: "APP_IPAD_PRO_3GEN_129",
	},
	"ipad-12.9": {
		platform: "ios",
		label: 'iPad 12.9"',
		sizes: [{ width: 2048, height: 2732 }],
		storeType: "APP_IPAD_PRO_3GEN_129",
	},
	"watch-ultra": {
		platform: "ios",
		label: "Apple Watch Ultra",
		sizes: [
			{ width: 410, height: 502 },
			{ width: 422, height: 514 },
		],
		storeType: "APP_WATCH_ULTRA",
	},
	"watch-series-10": {
		platform: "ios",
		label: "Apple Watch Series 10",
		sizes: [
			{ width: 416, height: 496 },
			{ width: 374, height: 446 },
		],
		storeType: "APP_WATCH_SERIES_10",
	},
	"watch-series-7": {
		platform: "ios",
		label: "Apple Watch Series 7",
		sizes: [
			{ width: 396, height: 484 },
			{ width: 352, height: 430 },
		],
		storeType: "APP_WATCH_SERIES_7",
	},
	"watch-series-4": {
		platform: "ios",
		label: "Apple Watch Series 4",
		sizes: [
			{ width: 368, height: 448 },
			{ width: 324, height: 394 },
		],
		storeType: "APP_WATCH_SERIES_4",
	},
	"watch-series-3": {
		platform: "ios",
		label: "Apple Watch Series 3",
		sizes: [
			{ width: 312, height: 390 },
			{ width: 272, height: 340 },
		],
		storeType: "APP_WATCH_SERIES_3",
	},
	// The iOS 27 search results asset: one landscape image per locale that Search
	// shows in place of the screenshots. It goes into the app's asset library and
	// is placed on the version localization, so App Review sees it with the version.
	"search-results": {
		platform: "ios",
		label: "Search results asset",
		sizes: [{ width: 3840, height: 2560 }],
		storeType: "APP_STORE_SEARCH_RESULTS_ASSET",
	},
	// Google Play (phone/tablet have no single fixed size → null)
	phone: {
		platform: "android",
		label: "Phone",
		sizes: [],
		storeType: "phoneScreenshots",
	},
	"tablet-7": {
		platform: "android",
		label: "7-inch tablet",
		sizes: [],
		storeType: "sevenInchScreenshots",
	},
	"tablet-10": {
		platform: "android",
		label: "10-inch tablet",
		sizes: [],
		storeType: "tenInchScreenshots",
	},
	"feature-graphic": {
		platform: "android",
		label: "Feature graphic",
		sizes: [{ width: 1024, height: 500 }],
		storeType: "featureGraphic",
	},
} as const;
export type DeviceFamilyId = keyof typeof DEVICE_FAMILIES;

export const isDeviceFamilyId = (value: string): value is DeviceFamilyId =>
	Object.hasOwn(DEVICE_FAMILIES, value);

/**
 * Apple families that upload through the App Asset Library as one creative
 * asset placed on each version localization, rather than into a screenshot set.
 */
export const APPLE_PLACEMENT_FAMILIES: ReadonlySet<DeviceFamilyId> = new Set([
	"search-results",
]);
