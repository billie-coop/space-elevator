import { createHash } from "node:crypto";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { AppleAuth } from "../auth/AppleAuth";
import { StoreApiError, type StoreError } from "../errors";
import { HttpClient } from "../http/HttpClient";
import { decodeJson } from "../http/json";

export const ASC_BASE_URL = "https://api.appstoreconnect.apple.com";

const AppResource = Schema.Struct({
	id: Schema.String,
	attributes: Schema.Struct({
		name: Schema.optional(Schema.NullOr(Schema.String)),
		bundleId: Schema.optional(Schema.NullOr(Schema.String)),
		sku: Schema.optional(Schema.NullOr(Schema.String)),
	}),
});
const AppsResponse = Schema.Struct({ data: Schema.Array(AppResource) });
export type AscApp = Schema.Schema.Type<typeof AppResource>;

const AppStoreVersion = Schema.Struct({
	id: Schema.String,
	attributes: Schema.Struct({
		versionString: Schema.optional(Schema.NullOr(Schema.String)),
		appStoreState: Schema.optional(Schema.NullOr(Schema.String)),
		/** Replaces the deprecated `appStoreState`, e.g. PENDING_DEVELOPER_RELEASE. */
		appVersionState: Schema.optional(Schema.NullOr(Schema.String)),
		/** MANUAL, AFTER_APPROVAL or SCHEDULED: what happens once App Review approves it. */
		releaseType: Schema.optional(Schema.NullOr(Schema.String)),
		platform: Schema.optional(Schema.NullOr(Schema.String)),
		copyright: Schema.optional(Schema.NullOr(Schema.String)),
	}),
});
const VersionsResponse = Schema.Struct({ data: Schema.Array(AppStoreVersion) });
const VersionResponse = Schema.Struct({ data: AppStoreVersion });
export type AscAppStoreVersion = Schema.Schema.Type<typeof AppStoreVersion>;

const PhasedReleaseResponse = Schema.Struct({
	data: Schema.NullOr(
		Schema.Struct({
			id: Schema.String,
			attributes: Schema.optional(
				Schema.Struct({
					phasedReleaseState: Schema.optional(Schema.NullOr(Schema.String)),
					currentDayNumber: Schema.optional(Schema.NullOr(Schema.Finite)),
				}),
			),
		}),
	),
});
/** A version's 7-day phased release: INACTIVE until the version is released. */
export interface AscPhasedRelease {
	readonly id: string;
	/** INACTIVE | ACTIVE | PAUSED | COMPLETE */
	readonly state?: string;
	readonly currentDayNumber?: number;
}

/** A TestFlight pre-release version groups builds under one marketing version. */
const PreReleaseVersion = Schema.Struct({
	id: Schema.String,
	attributes: Schema.optional(
		Schema.Struct({
			version: Schema.optional(Schema.NullOr(Schema.String)),
			platform: Schema.optional(Schema.NullOr(Schema.String)),
		}),
	),
});
const PreReleaseVersionsResponse = Schema.Struct({
	data: Schema.Array(PreReleaseVersion),
});

const Build = Schema.Struct({
	id: Schema.String,
	attributes: Schema.Struct({
		version: Schema.optional(Schema.NullOr(Schema.String)),
		processingState: Schema.optional(Schema.NullOr(Schema.String)),
	}),
});
const BuildsResponse = Schema.Struct({ data: Schema.Array(Build) });
const BuildLinkageResponse = Schema.Struct({
	data: Schema.NullOr(Schema.Struct({ id: Schema.String })),
});
export interface AscBuild {
	readonly id: string;
	/** CFBundleVersion (build number), e.g. "42". */
	readonly buildNumber?: string;
	/** PROCESSING | VALID | INVALID | … — only VALID builds are attachable. */
	readonly processingState?: string;
}

const BuildDetailResponse = Schema.Struct({
	data: Schema.Struct({
		id: Schema.String,
		attributes: Schema.Struct({
			version: Schema.optional(Schema.NullOr(Schema.String)),
			processingState: Schema.optional(Schema.NullOr(Schema.String)),
			usesNonExemptEncryption: Schema.optional(Schema.NullOr(Schema.Boolean)),
		}),
	}),
});
/** A build with its export compliance answer. */
export interface AscBuildDetail extends AscBuild {
	/** Undefined until export compliance is answered (Info.plist or App Store Connect). */
	readonly usesNonExemptEncryption?: boolean;
}

const ReviewSubmission = Schema.Struct({
	id: Schema.String,
	attributes: Schema.optional(
		Schema.Struct({
			state: Schema.optional(Schema.NullOr(Schema.String)),
			platform: Schema.optional(Schema.NullOr(Schema.String)),
		}),
	),
});
const ReviewSubmissionsResponse = Schema.Struct({
	data: Schema.Array(ReviewSubmission),
});
const ReviewSubmissionResponse = Schema.Struct({ data: ReviewSubmission });
const ReviewSubmissionItemsResponse = Schema.Struct({
	data: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			relationships: Schema.optional(
				Schema.Struct({
					appStoreVersion: Schema.optional(
						Schema.Struct({
							data: Schema.optional(
								Schema.NullOr(Schema.Struct({ id: Schema.String })),
							),
						}),
					),
				}),
			),
		}),
	),
});
/** Review submission states that are still open: being put together, waiting, in review, or rejected. */
export const OPEN_REVIEW_SUBMISSION_STATES = [
	"READY_FOR_REVIEW",
	"WAITING_FOR_REVIEW",
	"IN_REVIEW",
	"UNRESOLVED_ISSUES",
] as const;
/** What goes to App Review together. An app has at most one open submission per platform. */
export interface AscReviewSubmission {
	readonly id: string;
	/** READY_FOR_REVIEW | WAITING_FOR_REVIEW | IN_REVIEW | UNRESOLVED_ISSUES | CANCELING | COMPLETING | COMPLETE */
	readonly state?: string;
	/** The App Store versions among its items. */
	readonly appStoreVersionIds: ReadonlyArray<string>;
}

const reviewAttr = Schema.optional(Schema.NullOr(Schema.String));
const ReviewDetailResponse = Schema.Struct({
	data: Schema.Struct({
		id: Schema.String,
		attributes: Schema.Struct({
			contactFirstName: reviewAttr,
			contactLastName: reviewAttr,
			contactPhone: reviewAttr,
			contactEmail: reviewAttr,
			demoAccountRequired: Schema.optional(Schema.NullOr(Schema.Boolean)),
			demoAccountName: reviewAttr,
			demoAccountPassword: reviewAttr,
			notes: reviewAttr,
		}),
	}),
});
export type AscReviewDetail = Schema.Schema.Type<
	typeof ReviewDetailResponse
>["data"]["attributes"];

const categoryRel = Schema.optional(
	Schema.Struct({
		data: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
	}),
);
const AppInfoWithRel = Schema.Struct({
	id: Schema.String,
	relationships: Schema.optional(
		Schema.Struct({
			primaryCategory: categoryRel,
			secondaryCategory: categoryRel,
		}),
	),
});
const AppInfosWithRelResponse = Schema.Struct({
	data: Schema.Array(AppInfoWithRel),
});
const AppInfoWithRelResponse = Schema.Struct({ data: AppInfoWithRel });
export interface AscCategories {
	readonly primaryCategory?: string;
	readonly secondaryCategory?: string;
}

const VersionLocalization = Schema.Struct({
	id: Schema.String,
	attributes: Schema.Struct({
		locale: Schema.String,
		description: Schema.optional(Schema.NullOr(Schema.String)),
		keywords: Schema.optional(Schema.NullOr(Schema.String)),
		whatsNew: Schema.optional(Schema.NullOr(Schema.String)),
		promotionalText: Schema.optional(Schema.NullOr(Schema.String)),
		marketingUrl: Schema.optional(Schema.NullOr(Schema.String)),
		supportUrl: Schema.optional(Schema.NullOr(Schema.String)),
	}),
});
const VersionLocalizationsResponse = Schema.Struct({
	data: Schema.Array(VersionLocalization),
});
export type AscVersionLocalization = Schema.Schema.Type<
	typeof VersionLocalization
>;

const AppInfo = Schema.Struct({
	id: Schema.String,
	attributes: Schema.optional(
		Schema.Struct({
			appStoreState: Schema.optional(Schema.NullOr(Schema.String)),
		}),
	),
});
const AppInfosResponse = Schema.Struct({ data: Schema.Array(AppInfo) });
export interface AscAppInfo {
	readonly id: string;
	readonly appStoreState?: string;
}

const AppInfoLocalization = Schema.Struct({
	id: Schema.String,
	attributes: Schema.Struct({
		locale: Schema.String,
		name: Schema.optional(Schema.NullOr(Schema.String)),
		subtitle: Schema.optional(Schema.NullOr(Schema.String)),
		privacyPolicyUrl: Schema.optional(Schema.NullOr(Schema.String)),
		privacyPolicyText: Schema.optional(Schema.NullOr(Schema.String)),
	}),
});
const AppInfoLocalizationsResponse = Schema.Struct({
	data: Schema.Array(AppInfoLocalization),
});
export type AscAppInfoLocalization = Schema.Schema.Type<
	typeof AppInfoLocalization
>;

/** A placeholder id for a resource created inline, which the request's `included` defines. */
const localId = (name: string) => `\${${name}}`;

const nextLink = Schema.optional(
	Schema.Struct({ next: Schema.optional(Schema.NullOr(Schema.String)) }),
);
const toOne = Schema.optional(
	Schema.Struct({
		data: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
	}),
);

const AgeRatingResponse = Schema.Struct({
	data: Schema.Struct({
		id: Schema.String,
		attributes: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
	}),
});
/** The age-rating questionnaire's answers, keyed by Apple's field names. */
export interface AscAgeRating {
	readonly id: string;
	readonly attributes: Readonly<Record<string, unknown>>;
}

const AppContentRightsResponse = Schema.Struct({
	data: Schema.Struct({
		attributes: Schema.optional(
			Schema.Struct({
				contentRightsDeclaration: Schema.optional(Schema.NullOr(Schema.String)),
			}),
		),
	}),
});

const PriceScheduleResponse = Schema.Struct({
	data: Schema.Struct({
		id: Schema.String,
		relationships: Schema.optional(Schema.Struct({ baseTerritory: toOne })),
	}),
});
const ManualPricesPage = Schema.Struct({
	data: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			attributes: Schema.optional(
				Schema.Struct({
					startDate: Schema.optional(Schema.NullOr(Schema.String)),
					endDate: Schema.optional(Schema.NullOr(Schema.String)),
				}),
			),
			relationships: Schema.optional(Schema.Struct({ appPricePoint: toOne })),
		}),
	),
	included: Schema.optional(
		Schema.Array(
			Schema.Struct({
				type: Schema.String,
				id: Schema.String,
				attributes: Schema.optional(
					Schema.Struct({
						customerPrice: Schema.optional(Schema.NullOr(Schema.String)),
					}),
				),
			}),
		),
	),
	links: nextLink,
});
const PricePointsPage = Schema.Struct({
	data: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			attributes: Schema.optional(
				Schema.Struct({
					customerPrice: Schema.optional(Schema.NullOr(Schema.String)),
				}),
			),
		}),
	),
	links: nextLink,
});
/** The price in effect today: the base territory and that territory's customer price. */
export interface AscPrice {
	readonly baseTerritory?: string;
	readonly customerPrice?: string;
}

const AvailabilityResponse = Schema.Struct({
	data: Schema.Struct({
		id: Schema.String,
		attributes: Schema.optional(
			Schema.Struct({
				availableInNewTerritories: Schema.optional(
					Schema.NullOr(Schema.Boolean),
				),
			}),
		),
	}),
});
const TerritoryAvailabilitiesPage = Schema.Struct({
	data: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			attributes: Schema.optional(
				Schema.Struct({
					available: Schema.optional(Schema.NullOr(Schema.Boolean)),
				}),
			),
			relationships: Schema.optional(Schema.Struct({ territory: toOne })),
		}),
	),
	links: nextLink,
});
const TerritoriesPage = Schema.Struct({
	data: Schema.Array(Schema.Struct({ id: Schema.String })),
	links: nextLink,
});
export interface AscTerritoryAvailability {
	readonly id: string;
	/** Territory code, e.g. `USA`. */
	readonly territory: string;
	readonly available: boolean;
}
export interface AscAvailability {
	readonly id: string;
	readonly availableInNewTerritories: boolean;
	readonly territories: ReadonlyArray<AscTerritoryAvailability>;
}

/** A create returns the single created resource; all we need back is its id. */
const CreatedResponse = Schema.Struct({
	data: Schema.Struct({ id: Schema.String }),
});

/**
 * Reserving an asset hands back the exact requests Apple wants the bytes sent
 * to — possibly several, each covering a byte range of the file. Honouring the
 * ranges rather than assuming one whole-file PUT is what makes this work for
 * large assets.
 */
const UploadOperation = Schema.Struct({
	method: Schema.String,
	url: Schema.String,
	offset: Schema.Finite,
	length: Schema.Finite,
	requestHeaders: Schema.optional(
		Schema.Array(
			Schema.Struct({
				name: Schema.optional(Schema.NullOr(Schema.String)),
				value: Schema.optional(Schema.NullOr(Schema.String)),
			}),
		),
	),
});
const ReservedAssetResponse = Schema.Struct({
	data: Schema.Struct({
		id: Schema.String,
		attributes: Schema.Struct({
			uploadOperations: Schema.optional(
				Schema.NullOr(Schema.Array(UploadOperation)),
			),
		}),
	}),
});

const Screenshot = Schema.Struct({
	id: Schema.String,
	attributes: Schema.optional(
		Schema.Struct({
			sourceFileChecksum: Schema.optional(Schema.NullOr(Schema.String)),
			assetDeliveryState: Schema.optional(
				Schema.NullOr(
					Schema.Struct({
						state: Schema.optional(Schema.NullOr(Schema.String)),
					}),
				),
			),
		}),
	),
});
const ScreenshotSetWithShots = Schema.Struct({
	id: Schema.String,
	attributes: Schema.Struct({
		screenshotDisplayType: Schema.optional(Schema.NullOr(Schema.String)),
	}),
	relationships: Schema.optional(
		Schema.Struct({
			appScreenshots: Schema.optional(
				Schema.Struct({
					data: Schema.optional(
						Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.String }))),
					),
				}),
			),
		}),
	),
});
const ScreenshotSetsResponse = Schema.Struct({
	data: Schema.Array(ScreenshotSetWithShots),
	included: Schema.optional(Schema.Array(Screenshot)),
});
export interface AscScreenshotSet {
	readonly id: string;
	readonly displayType: string;
	/** In display order. */
	readonly shots: ReadonlyArray<AscScreenshot>;
}
/**
 * Every set on a localization with its screenshots, in one request. Apple caps
 * a set at 10 screenshots, which is also the most `limit[appScreenshots]` allows.
 */
const SCREENSHOT_SETS_QUERY =
	"include=appScreenshots&limit=50&limit[appScreenshots]=10" +
	"&fields[appScreenshots]=sourceFileChecksum,assetDeliveryState";

export interface AscScreenshot {
	readonly id: string;
	/** MD5 hex of the source file, as committed by {@link AscClient} `uploadScreenshot`. */
	readonly checksum?: string;
	/**
	 * AWAITING_UPLOAD (reserved, never committed) | UPLOAD_COMPLETE (processing) |
	 * COMPLETE | FAILED. A FAILED asset shows as a broken image.
	 */
	readonly deliveryState?: string;
}

// --- App Asset Library (creative assets such as the search results asset) ---

const AssetLibraryResponse = Schema.Struct({
	data: Schema.Struct({ id: Schema.String }),
});

const StateDetails = Schema.optional(
	Schema.NullOr(
		Schema.Array(
			Schema.Struct({
				code: Schema.optional(Schema.NullOr(Schema.String)),
				message: Schema.optional(Schema.NullOr(Schema.String)),
			}),
		),
	),
);

const AssetLibraryImage = Schema.Struct({
	id: Schema.String,
	attributes: Schema.optional(
		Schema.Struct({
			referenceName: Schema.optional(Schema.NullOr(Schema.String)),
			state: Schema.optional(Schema.NullOr(Schema.String)),
			stateDetails: StateDetails,
		}),
	),
});
const AssetLibraryImageResponse = Schema.Struct({ data: AssetLibraryImage });
const AssetLibraryImagesPage = Schema.Struct({
	data: Schema.Array(AssetLibraryImage),
	links: nextLink,
});

const Placement = Schema.Struct({
	id: Schema.String,
	attributes: Schema.optional(
		Schema.Struct({
			placementType: Schema.optional(Schema.NullOr(Schema.String)),
			state: Schema.optional(Schema.NullOr(Schema.String)),
		}),
	),
	relationships: Schema.optional(Schema.Struct({ image: toOne })),
});
const PlacementsPage = Schema.Struct({
	data: Schema.Array(Placement),
	included: Schema.optional(Schema.Array(AssetLibraryImage)),
	links: nextLink,
});

export interface AscAssetLibraryImage {
	readonly id: string;
	/** Ours to set; space-elevator keeps the file's MD5 in it, since Apple keeps no checksum for these. */
	readonly referenceName?: string;
	/**
	 * AWAITING_UPLOAD | UPLOAD_COMPLETE (processing) | PREPARE_FOR_SUBMISSION
	 * (processed, ready to place) | … through APPROVED | FAILED | REJECTED | ARCHIVED.
	 */
	readonly state?: string;
	/** Why processing failed, when it did. */
	readonly problems: ReadonlyArray<string>;
}

const toLibraryImage = (
	image: Schema.Schema.Type<typeof AssetLibraryImage>,
): AscAssetLibraryImage => {
	const a = image.attributes;
	return {
		id: image.id,
		...(a?.referenceName ? { referenceName: a.referenceName } : {}),
		...(a?.state ? { state: a.state } : {}),
		problems: (a?.stateDetails ?? []).map(
			(d) => d.message ?? d.code ?? "unknown",
		),
	};
};

/** An asset placed on a surface, such as a version localization's search results slot. */
export interface AscPlacement {
	readonly id: string;
	readonly placementType: string;
	/** Follows the version through review: ASSET_PROCESSING, PARENT_PREPARE_FOR_SUBMISSION … PARENT_APPROVED. */
	readonly state?: string;
	/** The image it shows, when it shows an image. */
	readonly image?: AscAssetLibraryImage;
}

const CustomerReview = Schema.Struct({
	id: Schema.String,
	attributes: Schema.Struct({
		rating: Schema.optional(Schema.NullOr(Schema.Finite)),
		title: Schema.optional(Schema.NullOr(Schema.String)),
		body: Schema.optional(Schema.NullOr(Schema.String)),
		reviewerNickname: Schema.optional(Schema.NullOr(Schema.String)),
		createdDate: Schema.optional(Schema.NullOr(Schema.String)),
		territory: Schema.optional(Schema.NullOr(Schema.String)),
	}),
	relationships: Schema.optional(
		Schema.Struct({
			response: Schema.optional(
				Schema.Struct({
					data: Schema.optional(
						Schema.NullOr(Schema.Struct({ id: Schema.String })),
					),
				}),
			),
		}),
	),
});
const CustomerReviewsResponse = Schema.Struct({
	data: Schema.Array(CustomerReview),
});
export type AscCustomerReview = Schema.Schema.Type<typeof CustomerReview>;

/**
 * Thin, typed App Store Connect client. Every call attaches a fresh-enough
 * bearer token from {@link AppleAuth} and decodes the JSON:API response with a
 * Schema so callers get typed data, not `unknown`.
 *
 * Apple splits a listing across two resources: app **name/subtitle** live in
 * `appInfoLocalizations`; everything else (description, keywords, promo text,
 * what's-new, URLs) lives in `appStoreVersionLocalizations`.
 */
export class AscClient extends Context.Service<
	AscClient,
	{
		readonly listApps: Effect.Effect<ReadonlyArray<AscApp>, StoreError>;
		readonly getAppByBundleId: (
			bundleId: string,
		) => Effect.Effect<AscApp | undefined, StoreError>;
		readonly getAppStoreVersions: (
			appId: string,
		) => Effect.Effect<ReadonlyArray<AscAppStoreVersion>, StoreError>;
		readonly getVersionLocalizations: (
			appStoreVersionId: string,
		) => Effect.Effect<ReadonlyArray<AscVersionLocalization>, StoreError>;
		/**
		 * Every appInfo on the app, with its state. An app has more than one — the
		 * live listing and the editable one — and name/subtitle are read-only on the
		 * live one, so a writer must choose rather than take the first.
		 */
		readonly getAppInfos: (
			appId: string,
		) => Effect.Effect<ReadonlyArray<AscAppInfo>, StoreError>;
		/** Localizations belonging to one specific appInfo. */
		readonly getAppInfoLocalizationsFor: (
			appInfoId: string,
		) => Effect.Effect<ReadonlyArray<AscAppInfoLocalization>, StoreError>;
		readonly getCustomerReviews: (
			appId: string,
			limit?: number,
		) => Effect.Effect<ReadonlyArray<AscCustomerReview>, StoreError>;
		/** Post the developer response to a customer review. Apple shows it publicly. */
		readonly respondToReview: (input: {
			readonly reviewId: string;
			readonly body: string;
		}) => Effect.Effect<void, StoreError>;
		readonly getAppReviewDetail: (
			appStoreVersionId: string,
		) => Effect.Effect<AscReviewDetail | undefined, StoreError>;
		readonly getCategories: (
			appId: string,
		) => Effect.Effect<AscCategories, StoreError>;
		/** One appInfo's categories; an app's live and editable appInfos can differ. */
		readonly getAppInfoCategories: (
			appInfoId: string,
		) => Effect.Effect<AscCategories, StoreError>;
		/** Set the categories given; one left out keeps its current value. */
		readonly setAppInfoCategories: (input: {
			readonly appInfoId: string;
			readonly primaryCategory?: string;
			readonly secondaryCategory?: string;
		}) => Effect.Effect<void, StoreError>;
		/** A version's App Review details with their id, or undefined when it has none yet. */
		readonly getReviewDetail: (
			appStoreVersionId: string,
		) => Effect.Effect<
			{ readonly id: string; readonly attributes: AscReviewDetail } | undefined,
			StoreError
		>;
		readonly updateReviewDetail: (input: {
			readonly reviewDetailId: string;
			readonly attributes: ReviewDetailAttributes;
		}) => Effect.Effect<void, StoreError>;
		/** Give a version its App Review details; returns the new resource's id. */
		readonly createReviewDetail: (input: {
			readonly appStoreVersionId: string;
			readonly attributes: ReviewDetailAttributes;
		}) => Effect.Effect<string, StoreError>;
		/** A localization's screenshot sets, each with its screenshots, in one request. */
		readonly getScreenshotSets: (
			versionLocalizationId: string,
		) => Effect.Effect<ReadonlyArray<AscScreenshotSet>, StoreError>;
		// --- writes (store release) ---
		/** Builds uploaded under the given marketing version, newest build first. */
		readonly findBuilds: (input: {
			readonly appId: string;
			readonly versionString: string;
		}) => Effect.Effect<ReadonlyArray<AscBuild>, StoreError>;
		/** Create a new (editable) App Store version for `versionString`. */
		readonly createAppStoreVersion: (input: {
			readonly appId: string;
			readonly versionString: string;
			readonly platform?: string;
		}) => Effect.Effect<AscAppStoreVersion, StoreError>;
		/** Write a version's own attributes (number, copyright) while it is still being prepared. */
		readonly updateAppStoreVersion: (input: {
			readonly appStoreVersionId: string;
			readonly attributes: AppStoreVersionAttributes;
		}) => Effect.Effect<void, StoreError>;
		/** The build attached to an App Store version, if any. */
		/** The version's phased release, or undefined when it releases to everyone at once. */
		readonly getPhasedRelease: (
			appStoreVersionId: string,
		) => Effect.Effect<AscPhasedRelease | undefined, StoreError>;
		/**
		 * Release a version that is PENDING_DEVELOPER_RELEASE (approved, held for a
		 * manual release). It goes on sale, or starts its phased release.
		 */
		readonly releaseVersion: (
			appStoreVersionId: string,
		) => Effect.Effect<void, StoreError>;
		/** One build, with its processing state and export compliance answer. */
		readonly getBuild: (
			buildId: string,
		) => Effect.Effect<AscBuildDetail, StoreError>;
		/** The app's open iOS review submissions (see {@link OPEN_REVIEW_SUBMISSION_STATES}), with their versions. */
		readonly listOpenReviewSubmissions: (
			appId: string,
		) => Effect.Effect<ReadonlyArray<AscReviewSubmission>, StoreError>;
		/** Start an iOS review submission; nothing goes to App Review until it's submitted. */
		readonly createReviewSubmission: (
			appId: string,
		) => Effect.Effect<AscReviewSubmission, StoreError>;
		/** Add an App Store version to a review submission. */
		readonly addReviewSubmissionItem: (input: {
			readonly reviewSubmissionId: string;
			readonly appStoreVersionId: string;
		}) => Effect.Effect<void, StoreError>;
		/** Send a review submission to App Review. */
		readonly submitReviewSubmission: (
			reviewSubmissionId: string,
		) => Effect.Effect<void, StoreError>;
		readonly getVersionBuildId: (
			appStoreVersionId: string,
		) => Effect.Effect<string | undefined, StoreError>;
		/** Select the processed build for an App Store version (build linkage). */
		readonly setVersionBuild: (input: {
			readonly appStoreVersionId: string;
			readonly buildId: string;
		}) => Effect.Effect<void, StoreError>;
		/** Write what's-new (and any other attrs) onto a version localization. */
		readonly updateVersionLocalization: (input: {
			readonly localizationId: string;
			readonly attributes: VersionLocalizationAttributes;
		}) => Effect.Effect<void, StoreError>;
		/**
		 * Create a version localization for a locale the version does not have yet.
		 * Apple seeds only the primary locale, so a listing that adds a language
		 * needs this before anything can be written to it.
		 */
		readonly createVersionLocalization: (input: {
			readonly appStoreVersionId: string;
			readonly locale: string;
			readonly attributes: VersionLocalizationAttributes;
		}) => Effect.Effect<string, StoreError>;
		/** Write name/subtitle/privacy onto an app-info localization (app-level). */
		readonly updateAppInfoLocalization: (input: {
			readonly localizationId: string;
			readonly attributes: AppInfoLocalizationAttributes;
		}) => Effect.Effect<void, StoreError>;
		/** Create an app-info localization for a locale the app does not have yet. */
		readonly createAppInfoLocalization: (input: {
			readonly appInfoId: string;
			readonly locale: string;
			readonly attributes: AppInfoLocalizationAttributes;
		}) => Effect.Effect<string, StoreError>;
		// --- writes (screenshot upload) ---
		/** Create the set for a display type on a localization; returns its id. */
		readonly createScreenshotSet: (input: {
			readonly versionLocalizationId: string;
			readonly displayType: string;
		}) => Effect.Effect<string, StoreError>;
		/** Delete a whole set and its screenshots. */
		readonly deleteScreenshotSet: (
			setId: string,
		) => Effect.Effect<void, StoreError>;
		readonly deleteScreenshot: (
			screenshotId: string,
		) => Effect.Effect<void, StoreError>;
		/**
		 * Upload one image into a set: reserve (which returns the upload operations
		 * Apple wants the bytes sent to), PUT the bytes, then commit with the MD5 of
		 * the source file so Apple can verify what it received.
		 */
		readonly uploadScreenshot: (input: {
			readonly setId: string;
			readonly fileName: string;
			readonly bytes: Uint8Array;
		}) => Effect.Effect<string, StoreError>;
		/** Set the display order of a set's screenshots (upload order is not kept). */
		readonly reorderScreenshots: (input: {
			readonly setId: string;
			readonly screenshotIds: ReadonlyArray<string>;
		}) => Effect.Effect<void, StoreError>;
		/** The id of the app's asset library: one per app, holding every creative asset. */
		readonly getAssetLibraryId: (
			appId: string,
		) => Effect.Effect<string, StoreError>;
		/** The library's images whose reference name is exactly `referenceName`. */
		readonly findAssetLibraryImages: (input: {
			readonly libraryId: string;
			readonly referenceName: string;
		}) => Effect.Effect<ReadonlyArray<AscAssetLibraryImage>, StoreError>;
		readonly getAssetLibraryImage: (
			imageId: string,
		) => Effect.Effect<AscAssetLibraryImage, StoreError>;
		/**
		 * Upload one image into the asset library: reserve, PUT the bytes where
		 * Apple says, then commit with `uploaded` alone (asset library commits take
		 * no checksum). Processing carries on after this returns.
		 */
		readonly uploadAssetLibraryImage: (input: {
			readonly libraryId: string;
			readonly category: "CREATIVE_ASSETS" | "APP_SCREENSHOTS_AND_PREVIEWS";
			readonly fileName: string;
			readonly referenceName: string;
			readonly bytes: Uint8Array;
		}) => Effect.Effect<string, StoreError>;
		/** A version localization's placements of one type, with their images. */
		readonly getPlacements: (input: {
			readonly versionLocalizationId: string;
			readonly placementType: string;
		}) => Effect.Effect<ReadonlyArray<AscPlacement>, StoreError>;
		/** Place a library image on a version localization. A placement can't be edited, only replaced. */
		readonly createPlacement: (input: {
			readonly versionLocalizationId: string;
			readonly placementType: string;
			/** From the reference data's `placementGroupId`s for the type, e.g. `DEFAULT_PROFILE`. */
			readonly placementGroup: string;
			readonly imageId: string;
		}) => Effect.Effect<string, StoreError>;
		/** Remove a placement; its image stays in the library. */
		readonly deletePlacement: (
			placementId: string,
		) => Effect.Effect<void, StoreError>;
		readonly getAgeRating: (
			appInfoId: string,
		) => Effect.Effect<AscAgeRating, StoreError>;
		readonly updateAgeRating: (input: {
			readonly ageRatingId: string;
			readonly attributes: Readonly<Record<string, string | boolean>>;
		}) => Effect.Effect<void, StoreError>;
		readonly getContentRights: (
			appId: string,
		) => Effect.Effect<string | undefined, StoreError>;
		readonly setContentRights: (input: {
			readonly appId: string;
			readonly contentRights: string;
		}) => Effect.Effect<void, StoreError>;
		/** The price in effect today; undefined when the app has no price schedule. */
		readonly getPrice: (
			appId: string,
		) => Effect.Effect<AscPrice | undefined, StoreError>;
		/** The id of the app's price point at `customerPrice` in `territory`, if there is one. */
		readonly findPricePoint: (input: {
			readonly appId: string;
			readonly territory: string;
			readonly customerPrice: string;
		}) => Effect.Effect<string | undefined, StoreError>;
		/** Replaces the price schedule with one price, from today. */
		readonly setPrice: (input: {
			readonly appId: string;
			readonly baseTerritory: string;
			readonly pricePointId: string;
		}) => Effect.Effect<void, StoreError>;
		/** Undefined when the app's availability has never been set. */
		readonly getAvailability: (
			appId: string,
		) => Effect.Effect<AscAvailability | undefined, StoreError>;
		/** Every App Store territory's code. */
		readonly listTerritories: Effect.Effect<ReadonlyArray<string>, StoreError>;
		readonly createAvailability: (input: {
			readonly appId: string;
			readonly availableInNewTerritories: boolean;
			readonly territories: ReadonlyArray<{
				readonly territory: string;
				readonly available: boolean;
			}>;
		}) => Effect.Effect<void, StoreError>;
		readonly setTerritoryAvailable: (input: {
			readonly territoryAvailabilityId: string;
			readonly available: boolean;
		}) => Effect.Effect<void, StoreError>;
	}
>()("space-elevator/AscClient") {}

/**
 * The version-scoped half of a listing. Writable only while the version is
 * editable — a READY_FOR_SALE version rejects these, which is why `push`
 * targets the editable version rather than the live one.
 */
export interface AppStoreVersionAttributes {
	readonly versionString?: string;
	readonly copyright?: string;
	/** MANUAL holds an approved version for a release request; AFTER_APPROVAL releases it at once. */
	readonly releaseType?: "MANUAL" | "AFTER_APPROVAL";
}

/** App Review's contact, demo account and notes for one version. */
export interface ReviewDetailAttributes {
	readonly contactFirstName?: string;
	readonly contactLastName?: string;
	readonly contactPhone?: string;
	readonly contactEmail?: string;
	readonly demoAccountRequired?: boolean;
	readonly demoAccountName?: string;
	readonly demoAccountPassword?: string;
	readonly notes?: string;
}

export interface VersionLocalizationAttributes {
	readonly description?: string;
	readonly keywords?: string;
	readonly promotionalText?: string;
	readonly whatsNew?: string;
	readonly marketingUrl?: string;
	readonly supportUrl?: string;
}

/** The app-scoped half. Editable independently of any version. */
export interface AppInfoLocalizationAttributes {
	readonly name?: string;
	readonly subtitle?: string;
	readonly privacyPolicyUrl?: string;
	readonly privacyPolicyText?: string;
}

export const AscClientLive = Layer.effect(
	AscClient,
	Effect.gen(function* () {
		const http = yield* HttpClient;
		const auth = yield* AppleAuth;

		const get = (path: string) =>
			Effect.gen(function* () {
				const bearer = yield* auth.token;
				const url = `${ASC_BASE_URL}${path}`;
				const res = yield* http.request({
					method: "GET",
					url,
					headers: {
						authorization: `Bearer ${bearer}`,
						accept: "application/json",
					},
				});
				return { url, res };
			});

		const getDecoded = <A, I>(path: string, schema: Schema.Codec<A, I>) =>
			get(path).pipe(
				Effect.flatMap(({ url, res }) =>
					decodeJson({ store: "apple", url, res, schema }),
				),
			);

		const send = (method: string, path: string, body: unknown) =>
			Effect.gen(function* () {
				const bearer = yield* auth.token;
				const url = `${ASC_BASE_URL}${path}`;
				const res = yield* http.request({
					method,
					url,
					headers: {
						authorization: `Bearer ${bearer}`,
						accept: "application/json",
						"content-type": "application/json",
					},
					body: JSON.stringify(body),
				});
				return { url, res };
			});

		const sendDecoded = <A, I>(
			method: string,
			path: string,
			body: unknown,
			schema: Schema.Codec<A, I>,
		) =>
			send(method, path, body).pipe(
				Effect.flatMap(({ url, res }) =>
					decodeJson({ store: "apple", url, res, schema }),
				),
			);

		/** Send a write and require a 2xx, discarding the body (PATCH/202/204). */
		const sendOk = (method: string, path: string, body: unknown) =>
			send(method, path, body).pipe(
				Effect.flatMap(({ url, res }) =>
					res.status >= 200 && res.status < 300
						? Effect.void
						: Effect.fail(
								new StoreApiError({
									store: "apple",
									status: res.status,
									url,
									body: res.body,
								}),
							),
				),
			);

		/** A missing to-one resource (404) as undefined; any other failure stays one. */
		const orMissing = <A, E extends StoreError, R>(
			effect: Effect.Effect<A, E, R>,
		) =>
			effect.pipe(
				Effect.catchIf(
					(e): e is E => e._tag === "StoreApiError" && e.status === 404,
					() => Effect.undefined,
				),
			);

		/** Every page of a list, following `links.next`. */
		const getAllPages = <
			A extends { readonly links?: { readonly next?: string | null } },
			I,
		>(
			path: string,
			schema: Schema.Codec<A, I>,
		) =>
			Effect.gen(function* () {
				const pages: Array<A> = [];
				let next: string | undefined = path;
				while (next) {
					const page: A = yield* getDecoded(next, schema);
					pages.push(page);
					const link = page.links?.next;
					next = link ? link.replace(ASC_BASE_URL, "") : undefined;
				}
				return pages;
			});

		/** PUT each byte range where a reservation says, with only its headers. */
		const putParts = (
			operations: ReadonlyArray<Schema.Schema.Type<typeof UploadOperation>>,
			bytes: Uint8Array,
		) =>
			Effect.forEach(
				operations,
				(op) =>
					Effect.gen(function* () {
						const headers: Record<string, string> = {};
						for (const h of op.requestHeaders ?? []) {
							if (h.name && h.value != null) headers[h.name] = h.value;
						}
						// The upload URL is pre-signed and NOT an ASC API path — no bearer.
						const res = yield* http.request({
							method: op.method,
							url: op.url,
							headers,
							body: bytes.subarray(op.offset, op.offset + op.length),
						});
						if (res.status < 200 || res.status >= 300) {
							return yield* new StoreApiError({
								store: "apple",
								status: res.status,
								url: op.url,
								body: res.body,
							});
						}
					}),
				{ discard: true },
			);

		return {
			listApps: getDecoded("/v1/apps", AppsResponse).pipe(
				Effect.map((r) => r.data),
			),

			getAppByBundleId: (bundleId: string) =>
				getDecoded(
					`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}`,
					AppsResponse,
				).pipe(Effect.map((r) => r.data[0])),

			getAppStoreVersions: (appId: string) =>
				getDecoded(
					`/v1/apps/${appId}/appStoreVersions?limit=20&fields[appStoreVersions]=versionString,appStoreState,appVersionState,releaseType,platform,copyright`,
					VersionsResponse,
				).pipe(Effect.map((r) => r.data)),

			getVersionLocalizations: (appStoreVersionId: string) =>
				getDecoded(
					`/v1/appStoreVersions/${appStoreVersionId}/appStoreVersionLocalizations`,
					VersionLocalizationsResponse,
				).pipe(Effect.map((r) => r.data)),

			getAppInfos: (appId: string) =>
				getDecoded(`/v1/apps/${appId}/appInfos`, AppInfosResponse).pipe(
					Effect.map((r): ReadonlyArray<AscAppInfo> =>
						r.data.map((info) => ({
							id: info.id,
							...(info.attributes?.appStoreState
								? { appStoreState: info.attributes.appStoreState }
								: {}),
						})),
					),
				),

			getAppInfoLocalizationsFor: (appInfoId: string) =>
				getDecoded(
					`/v1/appInfos/${appInfoId}/appInfoLocalizations`,
					AppInfoLocalizationsResponse,
				).pipe(Effect.map((r) => r.data)),

			getCustomerReviews: (appId: string, limit = 50) =>
				getDecoded(
					`/v1/apps/${appId}/customerReviews?sort=-createdDate&limit=${limit}&include=response`,
					CustomerReviewsResponse,
				).pipe(Effect.map((r) => r.data)),

			respondToReview: ({
				reviewId,
				body,
			}: {
				reviewId: string;
				body: string;
			}) =>
				sendOk("POST", "/v1/customerReviewResponses", {
					data: {
						type: "customerReviewResponses",
						attributes: { responseBody: body },
						relationships: {
							review: { data: { type: "customerReviews", id: reviewId } },
						},
					},
				}),

			getAppReviewDetail: (appStoreVersionId: string) =>
				getDecoded(
					`/v1/appStoreVersions/${appStoreVersionId}/appStoreReviewDetail`,
					ReviewDetailResponse,
				).pipe(
					Effect.map((r): AscReviewDetail | undefined => r.data.attributes),
					// Not every version has a review detail resource (404) → undefined.
					Effect.catchTag("StoreApiError", () => Effect.undefined),
				),

			getReviewDetail: (appStoreVersionId: string) =>
				getDecoded(
					`/v1/appStoreVersions/${appStoreVersionId}/appStoreReviewDetail`,
					ReviewDetailResponse,
				).pipe(
					Effect.map((r) => ({ id: r.data.id, attributes: r.data.attributes })),
					// A new version has no review detail resource yet (404) → undefined.
					Effect.catchTag("StoreApiError", () => Effect.undefined),
				),

			updateReviewDetail: ({ reviewDetailId, attributes }) =>
				sendOk("PATCH", `/v1/appStoreReviewDetails/${reviewDetailId}`, {
					data: {
						type: "appStoreReviewDetails",
						id: reviewDetailId,
						attributes,
					},
				}),

			createReviewDetail: ({ appStoreVersionId, attributes }) =>
				sendDecoded(
					"POST",
					"/v1/appStoreReviewDetails",
					{
						data: {
							type: "appStoreReviewDetails",
							attributes,
							relationships: {
								appStoreVersion: {
									data: { type: "appStoreVersions", id: appStoreVersionId },
								},
							},
						},
					},
					CreatedResponse,
				).pipe(Effect.map((r) => r.data.id)),

			getAppInfoCategories: (appInfoId: string) =>
				getDecoded(
					`/v1/appInfos/${appInfoId}?include=primaryCategory,secondaryCategory`,
					AppInfoWithRelResponse,
				).pipe(
					Effect.map((r): AscCategories => {
						const rel = r.data.relationships;
						return {
							primaryCategory: rel?.primaryCategory?.data?.id,
							secondaryCategory: rel?.secondaryCategory?.data?.id,
						};
					}),
				),

			setAppInfoCategories: ({
				appInfoId,
				primaryCategory,
				secondaryCategory,
			}) =>
				sendOk("PATCH", `/v1/appInfos/${appInfoId}`, {
					data: {
						type: "appInfos",
						id: appInfoId,
						relationships: {
							...(primaryCategory
								? {
										primaryCategory: {
											data: { type: "appCategories", id: primaryCategory },
										},
									}
								: {}),
							...(secondaryCategory
								? {
										secondaryCategory: {
											data: { type: "appCategories", id: secondaryCategory },
										},
									}
								: {}),
						},
					},
				}),

			getCategories: (appId: string) =>
				getDecoded(
					`/v1/apps/${appId}/appInfos?include=primaryCategory,secondaryCategory`,
					AppInfosWithRelResponse,
				).pipe(
					Effect.map((r): AscCategories => {
						const rel = r.data[0]?.relationships;
						return {
							primaryCategory: rel?.primaryCategory?.data?.id,
							secondaryCategory: rel?.secondaryCategory?.data?.id,
						};
					}),
				),

			getScreenshotSets: (versionLocalizationId: string) =>
				getDecoded(
					`/v1/appStoreVersionLocalizations/${versionLocalizationId}/appScreenshotSets?${SCREENSHOT_SETS_QUERY}`,
					ScreenshotSetsResponse,
				).pipe(
					Effect.map((r): ReadonlyArray<AscScreenshotSet> => {
						const shotsById = new Map(
							(r.included ?? []).map((shot) => [shot.id, shot]),
						);
						return r.data.map((set) => ({
							id: set.id,
							displayType: set.attributes.screenshotDisplayType ?? "UNKNOWN",
							shots: (set.relationships?.appScreenshots?.data ?? []).map(
								({ id }) => {
									const attributes = shotsById.get(id)?.attributes;
									const checksum = attributes?.sourceFileChecksum;
									const deliveryState = attributes?.assetDeliveryState?.state;
									return {
										id,
										...(checksum ? { checksum } : {}),
										...(deliveryState ? { deliveryState } : {}),
									};
								},
							),
						}));
					}),
				),

			findBuilds: ({ appId, versionString }) =>
				Effect.gen(function* () {
					// Builds sit under a preReleaseVersion keyed by the marketing version.
					const pre = yield* getDecoded(
						`/v1/preReleaseVersions?filter[app]=${appId}&filter[platform]=IOS&filter[version]=${encodeURIComponent(
							versionString,
						)}&limit=1`,
						PreReleaseVersionsResponse,
					);
					const preId = pre.data[0]?.id;
					if (!preId) return [] as ReadonlyArray<AscBuild>;
					// Note: the preReleaseVersions/{id}/builds sub-resource rejects `sort`
					// (PARAMETER_ERROR.ILLEGAL), so fetch unsorted and order client-side.
					const builds = yield* getDecoded(
						`/v1/preReleaseVersions/${preId}/builds?limit=20&fields[builds]=version,processingState`,
						BuildsResponse,
					);
					return builds.data
						.map((b): AscBuild => ({
							id: b.id,
							buildNumber: b.attributes.version ?? undefined,
							processingState: b.attributes.processingState ?? undefined,
						}))
						.sort(
							(a, b) => Number(b.buildNumber ?? 0) - Number(a.buildNumber ?? 0),
						);
				}),

			createAppStoreVersion: ({ appId, versionString, platform = "IOS" }) =>
				sendDecoded(
					"POST",
					"/v1/appStoreVersions",
					{
						data: {
							type: "appStoreVersions",
							attributes: { platform, versionString },
							relationships: { app: { data: { type: "apps", id: appId } } },
						},
					},
					VersionResponse,
				).pipe(Effect.map((r) => r.data)),

			updateAppStoreVersion: ({ appStoreVersionId, attributes }) =>
				sendOk("PATCH", `/v1/appStoreVersions/${appStoreVersionId}`, {
					data: { type: "appStoreVersions", id: appStoreVersionId, attributes },
				}),

			getPhasedRelease: (appStoreVersionId: string) =>
				orMissing(
					getDecoded(
						`/v1/appStoreVersions/${appStoreVersionId}/appStoreVersionPhasedRelease`,
						PhasedReleaseResponse,
					),
				).pipe(
					Effect.map((r) =>
						r?.data
							? {
									id: r.data.id,
									...(r.data.attributes?.phasedReleaseState
										? { state: r.data.attributes.phasedReleaseState }
										: {}),
									...(r.data.attributes?.currentDayNumber != null
										? { currentDayNumber: r.data.attributes.currentDayNumber }
										: {}),
								}
							: undefined,
					),
				),

			releaseVersion: (appStoreVersionId: string) =>
				sendOk("POST", "/v1/appStoreVersionReleaseRequests", {
					data: {
						type: "appStoreVersionReleaseRequests",
						relationships: {
							appStoreVersion: {
								data: { type: "appStoreVersions", id: appStoreVersionId },
							},
						},
					},
				}),

			getBuild: (buildId: string) =>
				getDecoded(
					`/v1/builds/${buildId}?fields[builds]=version,processingState,usesNonExemptEncryption`,
					BuildDetailResponse,
				).pipe(
					Effect.map(({ data }): AscBuildDetail => ({
						id: data.id,
						...(data.attributes.version
							? { buildNumber: data.attributes.version }
							: {}),
						...(data.attributes.processingState
							? { processingState: data.attributes.processingState }
							: {}),
						...(data.attributes.usesNonExemptEncryption != null
							? {
									usesNonExemptEncryption:
										data.attributes.usesNonExemptEncryption,
								}
							: {}),
					})),
				),

			listOpenReviewSubmissions: (appId: string) =>
				Effect.gen(function* () {
					const submissions = yield* getDecoded(
						`/v1/apps/${appId}/reviewSubmissions?filter[platform]=IOS&filter[state]=${OPEN_REVIEW_SUBMISSION_STATES.join(",")}&limit=20`,
						ReviewSubmissionsResponse,
					);
					const out: Array<AscReviewSubmission> = [];
					for (const submission of submissions.data) {
						const items = yield* getDecoded(
							`/v1/reviewSubmissions/${submission.id}/items?include=appStoreVersion&fields[appStoreVersions]=versionString&limit=50`,
							ReviewSubmissionItemsResponse,
						);
						out.push({
							id: submission.id,
							...(submission.attributes?.state
								? { state: submission.attributes.state }
								: {}),
							appStoreVersionIds: items.data.flatMap((item) => {
								const id = item.relationships?.appStoreVersion?.data?.id;
								return id ? [id] : [];
							}),
						});
					}
					return out;
				}),

			createReviewSubmission: (appId: string) =>
				sendDecoded(
					"POST",
					"/v1/reviewSubmissions",
					{
						data: {
							type: "reviewSubmissions",
							attributes: { platform: "IOS" },
							relationships: { app: { data: { type: "apps", id: appId } } },
						},
					},
					ReviewSubmissionResponse,
				).pipe(
					Effect.map(({ data }) => ({
						id: data.id,
						...(data.attributes?.state ? { state: data.attributes.state } : {}),
						appStoreVersionIds: [],
					})),
				),

			addReviewSubmissionItem: ({ reviewSubmissionId, appStoreVersionId }) =>
				sendOk("POST", "/v1/reviewSubmissionItems", {
					data: {
						type: "reviewSubmissionItems",
						relationships: {
							reviewSubmission: {
								data: { type: "reviewSubmissions", id: reviewSubmissionId },
							},
							appStoreVersion: {
								data: { type: "appStoreVersions", id: appStoreVersionId },
							},
						},
					},
				}),

			submitReviewSubmission: (reviewSubmissionId: string) =>
				sendOk("PATCH", `/v1/reviewSubmissions/${reviewSubmissionId}`, {
					data: {
						type: "reviewSubmissions",
						id: reviewSubmissionId,
						attributes: { submitted: true },
					},
				}),

			getVersionBuildId: (appStoreVersionId: string) =>
				getDecoded(
					`/v1/appStoreVersions/${appStoreVersionId}/relationships/build`,
					BuildLinkageResponse,
				).pipe(Effect.map((r) => r.data?.id)),

			setVersionBuild: ({ appStoreVersionId, buildId }) =>
				sendOk("PATCH", `/v1/appStoreVersions/${appStoreVersionId}`, {
					data: {
						type: "appStoreVersions",
						id: appStoreVersionId,
						relationships: { build: { data: { type: "builds", id: buildId } } },
					},
				}),

			updateVersionLocalization: ({ localizationId, attributes }) =>
				sendOk("PATCH", `/v1/appStoreVersionLocalizations/${localizationId}`, {
					data: {
						type: "appStoreVersionLocalizations",
						id: localizationId,
						attributes,
					},
				}),

			createVersionLocalization: ({ appStoreVersionId, locale, attributes }) =>
				sendDecoded(
					"POST",
					"/v1/appStoreVersionLocalizations",
					{
						data: {
							type: "appStoreVersionLocalizations",
							attributes: { locale, ...attributes },
							relationships: {
								appStoreVersion: {
									data: { type: "appStoreVersions", id: appStoreVersionId },
								},
							},
						},
					},
					CreatedResponse,
				).pipe(Effect.map((r) => r.data.id)),

			updateAppInfoLocalization: ({ localizationId, attributes }) =>
				sendOk("PATCH", `/v1/appInfoLocalizations/${localizationId}`, {
					data: {
						type: "appInfoLocalizations",
						id: localizationId,
						attributes,
					},
				}),

			createAppInfoLocalization: ({ appInfoId, locale, attributes }) =>
				sendDecoded(
					"POST",
					"/v1/appInfoLocalizations",
					{
						data: {
							type: "appInfoLocalizations",
							attributes: { locale, ...attributes },
							relationships: {
								appInfo: { data: { type: "appInfos", id: appInfoId } },
							},
						},
					},
					CreatedResponse,
				).pipe(Effect.map((created) => created.data.id)),

			createScreenshotSet: ({ versionLocalizationId, displayType }) =>
				sendDecoded(
					"POST",
					"/v1/appScreenshotSets",
					{
						data: {
							type: "appScreenshotSets",
							attributes: { screenshotDisplayType: displayType },
							relationships: {
								appStoreVersionLocalization: {
									data: {
										type: "appStoreVersionLocalizations",
										id: versionLocalizationId,
									},
								},
							},
						},
					},
					CreatedResponse,
				).pipe(Effect.map((created) => created.data.id)),

			deleteScreenshotSet: (setId: string) =>
				sendOk("DELETE", `/v1/appScreenshotSets/${setId}`, undefined),

			deleteScreenshot: (screenshotId: string) =>
				sendOk("DELETE", `/v1/appScreenshots/${screenshotId}`, undefined),

			uploadScreenshot: ({ setId, fileName, bytes }) =>
				Effect.gen(function* () {
					const reserved = yield* sendDecoded(
						"POST",
						"/v1/appScreenshots",
						{
							data: {
								type: "appScreenshots",
								attributes: { fileSize: bytes.byteLength, fileName },
								relationships: {
									appScreenshotSet: {
										data: { type: "appScreenshotSets", id: setId },
									},
								},
							},
						},
						ReservedAssetResponse,
					);

					yield* putParts(
						reserved.data.attributes.uploadOperations ?? [],
						bytes,
					);

					// Committing without the checksum leaves the asset in a failed state
					// that the console shows as a broken image rather than an error.
					const checksum = createHash("md5").update(bytes).digest("hex");
					yield* sendOk("PATCH", `/v1/appScreenshots/${reserved.data.id}`, {
						data: {
							type: "appScreenshots",
							id: reserved.data.id,
							attributes: { uploaded: true, sourceFileChecksum: checksum },
						},
					});
					return reserved.data.id;
				}),

			reorderScreenshots: ({ setId, screenshotIds }) =>
				sendOk(
					`PATCH`,
					`/v1/appScreenshotSets/${setId}/relationships/appScreenshots`,
					{
						data: screenshotIds.map((id) => ({ type: "appScreenshots", id })),
					},
				),

			getAssetLibraryId: (appId: string) =>
				getDecoded(`/v1/apps/${appId}/assetLibrary`, AssetLibraryResponse).pipe(
					Effect.map((r) => r.data.id),
				),

			findAssetLibraryImages: ({ libraryId, referenceName }) =>
				getAllPages(
					`/v1/appAssetLibraries/${libraryId}/images?filter[referenceName]=${encodeURIComponent(
						referenceName,
					)}&fields[appAssetLibraryImages]=referenceName,state,stateDetails&limit=200`,
					AssetLibraryImagesPage,
				).pipe(
					Effect.map((pages) =>
						pages
							.flatMap((p) => p.data)
							.map(toLibraryImage)
							// The filter's matching rules aren't documented; only an exact name counts.
							.filter((image) => image.referenceName === referenceName),
					),
				),

			getAssetLibraryImage: (imageId: string) =>
				getDecoded(
					`/v1/appAssetLibraryImages/${imageId}?fields[appAssetLibraryImages]=referenceName,state,stateDetails`,
					AssetLibraryImageResponse,
				).pipe(Effect.map((r) => toLibraryImage(r.data))),

			uploadAssetLibraryImage: ({
				libraryId,
				category,
				fileName,
				referenceName,
				bytes,
			}) =>
				Effect.gen(function* () {
					const reserved = yield* sendDecoded(
						"POST",
						"/v1/appAssetLibraryImages",
						{
							data: {
								type: "appAssetLibraryImages",
								attributes: {
									category,
									fileName,
									fileSize: bytes.byteLength,
									referenceName,
								},
								relationships: {
									assetLibrary: {
										data: { type: "appAssetLibraries", id: libraryId },
									},
								},
							},
						},
						ReservedAssetResponse,
					);
					yield* putParts(
						reserved.data.attributes.uploadOperations ?? [],
						bytes,
					);
					// Apple checks the bytes against the reserved fileSize; there's no checksum to send.
					yield* sendOk(
						"PATCH",
						`/v1/appAssetLibraryImages/${reserved.data.id}`,
						{
							data: {
								type: "appAssetLibraryImages",
								id: reserved.data.id,
								attributes: { uploaded: true },
							},
						},
					);
					return reserved.data.id;
				}),

			getPlacements: ({ versionLocalizationId, placementType }) =>
				getAllPages(
					`/v1/appStoreVersionLocalizations/${versionLocalizationId}/placements?filter[placementType]=${placementType}&include=image&fields[appAssetLibraryImages]=referenceName,state,stateDetails&limit=50`,
					PlacementsPage,
				).pipe(
					Effect.map((pages) => {
						const images = new Map(
							pages
								.flatMap((p) => p.included ?? [])
								.map((image) => [image.id, toLibraryImage(image)]),
						);
						return pages
							.flatMap((p) => p.data)
							.map((placement): AscPlacement => {
								const imageId = placement.relationships?.image?.data?.id;
								const image = imageId ? images.get(imageId) : undefined;
								const state = placement.attributes?.state;
								return {
									id: placement.id,
									placementType:
										placement.attributes?.placementType ?? placementType,
									...(state ? { state } : {}),
									...(image ? { image } : {}),
								};
							});
					}),
				),

			createPlacement: ({
				versionLocalizationId,
				placementType,
				placementGroup,
				imageId,
			}) =>
				sendDecoded(
					"POST",
					"/v1/appAssetLibraryPlacements",
					{
						data: {
							type: "appAssetLibraryPlacements",
							attributes: { placementType, placementGroup },
							relationships: {
								image: {
									data: { type: "appAssetLibraryImages", id: imageId },
								},
								appStoreVersionLocalization: {
									data: {
										type: "appStoreVersionLocalizations",
										id: versionLocalizationId,
									},
								},
							},
						},
					},
					CreatedResponse,
				).pipe(Effect.map((created) => created.data.id)),

			deletePlacement: (placementId: string) =>
				sendOk(
					"DELETE",
					`/v1/appAssetLibraryPlacements/${placementId}`,
					undefined,
				),

			getAgeRating: (appInfoId: string) =>
				getDecoded(
					`/v1/appInfos/${appInfoId}/ageRatingDeclaration`,
					AgeRatingResponse,
				).pipe(
					Effect.map((r) => ({
						id: r.data.id,
						attributes: r.data.attributes ?? {},
					})),
				),

			updateAgeRating: ({ ageRatingId, attributes }) =>
				sendOk("PATCH", `/v1/ageRatingDeclarations/${ageRatingId}`, {
					data: { type: "ageRatingDeclarations", id: ageRatingId, attributes },
				}),

			getContentRights: (appId: string) =>
				getDecoded(
					`/v1/apps/${appId}?fields[apps]=contentRightsDeclaration`,
					AppContentRightsResponse,
				).pipe(
					Effect.map(
						(r) => r.data.attributes?.contentRightsDeclaration ?? undefined,
					),
				),

			setContentRights: ({ appId, contentRights }) =>
				sendOk("PATCH", `/v1/apps/${appId}`, {
					data: {
						type: "apps",
						id: appId,
						attributes: { contentRightsDeclaration: contentRights },
					},
				}),

			getPrice: (appId: string) =>
				Effect.gen(function* () {
					const schedule = yield* orMissing(
						getDecoded(
							`/v1/apps/${appId}/appPriceSchedule?include=baseTerritory`,
							PriceScheduleResponse,
						),
					);
					const baseTerritory =
						schedule?.data.relationships?.baseTerritory?.data?.id;
					if (!schedule || !baseTerritory) return undefined;
					const pages = yield* getAllPages(
						`/v1/appPriceSchedules/${schedule.data.id}/manualPrices?filter[territory]=${baseTerritory}&include=appPricePoint&fields[appPricePoints]=customerPrice&limit=200`,
						ManualPricesPage,
					);
					const prices = pages.flatMap((p) => p.data);
					const customerPriceOf = new Map(
						pages
							.flatMap((p) => p.included ?? [])
							.filter((i) => i.type === "appPricePoints")
							.map((i) => [i.id, i.attributes?.customerPrice ?? undefined]),
					);
					// Dates are YYYY-MM-DD, so they compare as strings.
					const today = DateTime.formatIsoDate(
						DateTime.setZone(yield* DateTime.now, DateTime.zoneMakeLocal()),
					);
					const current = prices
						.filter((p) => (p.attributes?.startDate ?? "") <= today)
						.filter(
							(p) => !p.attributes?.endDate || p.attributes.endDate > today,
						)
						.sort((a, b) =>
							(b.attributes?.startDate ?? "").localeCompare(
								a.attributes?.startDate ?? "",
							),
						)[0];
					const pointId = current?.relationships?.appPricePoint?.data?.id;
					const customerPrice = pointId
						? customerPriceOf.get(pointId)
						: undefined;
					return {
						baseTerritory,
						...(customerPrice ? { customerPrice } : {}),
					} satisfies AscPrice;
				}),

			findPricePoint: ({ appId, territory, customerPrice }) =>
				getAllPages(
					`/v1/apps/${appId}/appPricePoints?filter[territory]=${territory}&fields[appPricePoints]=customerPrice&limit=200`,
					PricePointsPage,
				).pipe(
					Effect.map(
						(pages) =>
							pages
								.flatMap((p) => p.data)
								.find(
									(point) => point.attributes?.customerPrice === customerPrice,
								)?.id,
					),
				),

			setPrice: ({ appId, baseTerritory, pricePointId }) =>
				sendOk("POST", "/v1/appPriceSchedules", {
					data: {
						type: "appPriceSchedules",
						relationships: {
							app: { data: { type: "apps", id: appId } },
							baseTerritory: {
								data: { type: "territories", id: baseTerritory },
							},
							manualPrices: {
								data: [{ type: "appPrices", id: localId("price") }],
							},
						},
					},
					included: [
						{
							type: "appPrices",
							id: localId("price"),
							attributes: { startDate: null },
							relationships: {
								appPricePoint: {
									data: { type: "appPricePoints", id: pricePointId },
								},
							},
						},
					],
				}),

			getAvailability: (appId: string) =>
				Effect.gen(function* () {
					const availability = yield* orMissing(
						getDecoded(
							`/v1/apps/${appId}/appAvailabilityV2?fields[appAvailabilities]=availableInNewTerritories`,
							AvailabilityResponse,
						),
					);
					if (!availability) return undefined;
					const pages = yield* getAllPages(
						`/v2/appAvailabilities/${availability.data.id}/territoryAvailabilities?include=territory&fields[territoryAvailabilities]=available,territory&limit=200`,
						TerritoryAvailabilitiesPage,
					);
					return {
						id: availability.data.id,
						availableInNewTerritories:
							availability.data.attributes?.availableInNewTerritories ?? false,
						territories: pages
							.flatMap((p) => p.data)
							.flatMap((t) => {
								const territory = t.relationships?.territory?.data?.id;
								return territory
									? [
											{
												id: t.id,
												territory,
												available: t.attributes?.available ?? false,
											},
										]
									: [];
							}),
					} satisfies AscAvailability;
				}),

			listTerritories: getAllPages(
				"/v1/territories?limit=200",
				TerritoriesPage,
			).pipe(
				Effect.map((pages) => pages.flatMap((p) => p.data.map((t) => t.id))),
			),

			createAvailability: ({ appId, availableInNewTerritories, territories }) =>
				sendOk("POST", "/v2/appAvailabilities", {
					data: {
						type: "appAvailabilities",
						attributes: { availableInNewTerritories },
						relationships: {
							app: { data: { type: "apps", id: appId } },
							territoryAvailabilities: {
								data: territories.map((t) => ({
									type: "territoryAvailabilities",
									id: localId(t.territory),
								})),
							},
						},
					},
					included: territories.map((t) => ({
						type: "territoryAvailabilities",
						id: localId(t.territory),
						attributes: { available: t.available },
						relationships: {
							territory: { data: { type: "territories", id: t.territory } },
						},
					})),
				}),

			setTerritoryAvailable: ({ territoryAvailabilityId, available }) =>
				sendOk(
					"PATCH",
					`/v1/territoryAvailabilities/${territoryAvailabilityId}`,
					{
						data: {
							type: "territoryAvailabilities",
							id: territoryAvailabilityId,
							attributes: { available },
						},
					},
				),
		};
	}),
);
