import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { Effect, Schedule } from "effect";
import { type AscAssetLibraryImage, AscClient } from "../clients/AscClient";
import { StoreConfigError, type StoreError } from "../errors";
import { DEVICE_FAMILIES } from "../schema/store-config";
import type { ResolvedSource, ScreenshotSetPlan } from "./screenshots-upload";

/**
 * Apple's creative assets (the iOS 27 search results asset): one image per
 * locale, uploaded into the app's asset library and placed on the version
 * localization. A placement travels through App Review with its version, so
 * there's nothing to submit separately.
 *
 * Apple keeps no checksum for library images, so the image's reference name
 * carries the file's MD5. That's how a later run sees the live image is already
 * this file, and how a second locale with the same file reuses the upload.
 */

/** The reference name an image uploaded for `family` with this MD5 carries. */
export const placementReferenceName = (args: {
	readonly family: string;
	readonly md5: string;
}): string => `${args.family} ${args.md5}`;

/**
 * The placement group of a slot that isn't per device. Apple's reference data
 * (`GET /v1/appAssetLibraryRefData?filter[placementTypes]=APP_STORE_SEARCH_RESULTS_ASSET`)
 * maps the search results asset to this one group, one image per version.
 */
export const DEFAULT_PLACEMENT_GROUP = "DEFAULT_PROFILE";

/** Images that can't be placed again: never committed, broken, turned down or retired. */
const UNUSABLE_IMAGE_STATES = [
	"AWAITING_UPLOAD",
	"FAILED",
	"REJECTED",
	"ARCHIVED",
];

const usable = (image: AscAssetLibraryImage | undefined): boolean =>
	image !== undefined && !UNUSABLE_IMAGE_STATES.includes(image.state ?? "");

/** Committed but not processed yet. */
const PROCESSING_STATES = ["AWAITING_UPLOAD", "UPLOAD_COMPLETE"];

/** Waits for a new image to process: 5s apart, about 2 minutes in all. */
export const PROCESSING_WAIT: Schedule.Schedule<unknown> = Schedule.spaced(
	"5 seconds",
).pipe(Schedule.upTo({ times: 24 }));

/** The one file a placement family's folder holds, with its MD5. */
const singleFile = (
	source: ResolvedSource,
): Effect.Effect<
	{ readonly file: string; readonly md5: string; readonly bytes: Uint8Array },
	StoreConfigError
> =>
	Effect.gen(function* () {
		const [file, ...rest] = source.files;
		if (!file || rest.length > 0) {
			return yield* new StoreConfigError({
				key: `screenshots.${source.locale}.${source.family}`,
				message: `${DEVICE_FAMILIES[source.family].label} takes one image per locale; ${source.dir} has ${source.files.length}`,
			});
		}
		const bytes = yield* Effect.tryPromise({
			try: () => readFile(file),
			catch: (cause) =>
				new StoreConfigError({
					key: file,
					message: `could not read ${file}: ${cause instanceof Error ? cause.message : String(cause)}`,
				}),
		});
		const md5 = createHash("md5").update(bytes).digest("hex");
		return { file, md5, bytes };
	});

/** Whether the localization already shows exactly this file, and what an upload would change. */
export const planApplePlacement = (args: {
	/** Undefined when the version has no localization for this locale yet. */
	readonly localizationId: string | undefined;
	readonly source: ResolvedSource;
}): Effect.Effect<ScreenshotSetPlan, StoreError, AscClient> =>
	Effect.gen(function* () {
		const placementType = DEVICE_FAMILIES[args.source.family].storeType;
		const { md5 } = yield* singleFile(args.source);
		const live = args.localizationId
			? yield* (yield* AscClient).getPlacements({
					versionLocalizationId: args.localizationId,
					placementType,
				})
			: [];
		const name = placementReferenceName({ family: args.source.family, md5 });
		const unchanged =
			live.length === 1 &&
			live[0]?.image?.referenceName === name &&
			usable(live[0]?.image);
		return {
			source: args.source,
			storeType: placementType,
			live: live.length,
			status: unchanged ? "unchanged" : "upload",
			remove: unchanged ? 0 : live.length,
			add: unchanged ? 0 : 1,
		};
	});

export interface ApplePlacementResult {
	readonly removed: number;
	/** 0 when the image was already in the library (another locale, or an earlier run) and was reused. */
	readonly uploaded: number;
	readonly skipped: boolean;
}

/**
 * Make the localization show exactly the source's one image: reuse the library
 * image with this MD5 or upload it, wait for it to process, then replace
 * whatever placement of this type the localization has.
 */
export const syncApplePlacement = (args: {
	/** The app's asset library id, read once per run. */
	readonly libraryId: Effect.Effect<string, StoreError, AscClient>;
	readonly localizationId: string;
	readonly source: ResolvedSource;
	readonly processingWait?: Schedule.Schedule<unknown>;
}): Effect.Effect<ApplePlacementResult, StoreError, AscClient> =>
	Effect.gen(function* () {
		const asc = yield* AscClient;
		const placementType = DEVICE_FAMILIES[args.source.family].storeType;
		const { file, md5, bytes } = yield* singleFile(args.source);
		const referenceName = placementReferenceName({
			family: args.source.family,
			md5,
		});

		const live = yield* asc.getPlacements({
			versionLocalizationId: args.localizationId,
			placementType,
		});
		const current = live[0];
		if (
			live.length === 1 &&
			current?.image?.referenceName === referenceName &&
			usable(current.image)
		) {
			return { removed: 0, uploaded: 0, skipped: true };
		}

		const libraryId = yield* args.libraryId;
		const existing = (yield* asc.findAssetLibraryImages({
			libraryId,
			referenceName,
		})).find(usable);
		const imageId =
			existing?.id ??
			(yield* asc.uploadAssetLibraryImage({
				libraryId,
				category: "CREATIVE_ASSETS",
				fileName: basename(file),
				referenceName,
				bytes,
			}));

		// Apple takes a placement while the image still processes, but a file it
		// can't use only shows up as FAILED, so wait to say why before placing it.
		const processed = yield* asc.getAssetLibraryImage(imageId).pipe(
			Effect.repeat({
				schedule: args.processingWait ?? PROCESSING_WAIT,
				until: (image) => !PROCESSING_STATES.includes(image.state ?? ""),
			}),
		);
		if (processed.state === "FAILED") {
			return yield* new StoreConfigError({
				key: file,
				message: `App Store Connect could not process ${file}${
					processed.problems.length ? `: ${processed.problems.join("; ")}` : ""
				}. Apple takes a 3:2 JPEG or PNG with no alpha channel, ${DEVICE_FAMILIES[
					args.source.family
				].sizes
					.map((s) => `${s.width} × ${s.height}`)
					.join(" or ")} at most.`,
			});
		}

		// A placement can't be edited, and the slot holds one: delete, then place.
		for (const placement of live) yield* asc.deletePlacement(placement.id);
		yield* asc.createPlacement({
			versionLocalizationId: args.localizationId,
			placementType,
			placementGroup: DEFAULT_PLACEMENT_GROUP,
			imageId,
		});
		return {
			removed: live.length,
			uploaded: existing ? 0 : 1,
			skipped: false,
		};
	});
