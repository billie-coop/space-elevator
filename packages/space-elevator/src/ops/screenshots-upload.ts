import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Effect, Schedule } from "effect";
import {
	AscClient,
	type AscScreenshot,
	type AscScreenshotSet,
} from "../clients/AscClient";
import {
	PlayClient,
	type PlayImage,
	type PlayImageUploadResult,
} from "../clients/PlayClient";
import {
	type StoreApiError,
	StoreConfigError,
	type StoreError,
} from "../errors";
import { resolveScreenshotFiles, screenshotDir } from "../schema/screenshots";
import {
	APPLE_PLACEMENT_FAMILIES,
	type AppleStoreConfig,
	DEVICE_FAMILIES,
	type DeviceFamilyId,
	isDeviceFamilyId,
	type PlayStoreConfig,
	type ScreenshotSources,
} from "../schema/store-config";
import { planApplePlacement, syncApplePlacement } from "./asset-placements";
import { ASC_EDITABLE_STATES, resolveAppId } from "./release";

/**
 * `space-elevator upload` — push generated store images to both stores.
 *
 * Generation stays with each app's own pipeline; this
 * only uploads. Sources come from the `screenshots` map in the app's
 * metadata.json when present, and from the conventional
 * `stores/<platform>/screenshots/<locale>/<family>/` otherwise.
 *
 * Ordering is filename order, which is why the generators emit `01-…`, `02-…`.
 * Apple keeps no upload order of its own, so it is set explicitly afterwards.
 *
 * A set whose live images already hash the same as the local files, in the same
 * order, is skipped: Apple keeps the MD5 each screenshot was committed with,
 * Play reports sha1/sha256 per image. On Apple, a set that differs changes image
 * by image (see {@link diffAppleSet}); a Play set is replaced whole.
 *
 * Apple's search results asset (`search-results`) isn't a screenshot set: it
 * goes through the asset library, see `asset-placements.ts`.
 */

/** One family's worth of images to upload, already resolved to real files. */
export interface ResolvedSource {
	readonly locale: string;
	readonly family: DeviceFamilyId;
	readonly dir: string;
	readonly files: ReadonlyArray<string>;
}

const dirFor = (args: {
	readonly appDir: string;
	readonly platformDir: string;
	readonly configured: ScreenshotSources | undefined;
	readonly locale: string;
	readonly family: DeviceFamilyId;
}): string => {
	const override = args.configured?.[args.locale]?.[args.family];
	return override
		? join(args.appDir, override)
		: screenshotDir({
				platformDir: args.platformDir,
				locale: args.locale,
				deviceFamily: args.family,
			});
};

/**
 * Resolve every family for a platform down to actual files. Families with no
 * images are dropped rather than erroring — an app that ships iPhone shots but
 * no iPad ones is a normal configuration, not a mistake.
 */
export const resolveSources = (args: {
	readonly appDir: string;
	readonly platform: "ios" | "android";
	readonly locales: ReadonlyArray<string>;
	readonly configured: ScreenshotSources | undefined;
}): Effect.Effect<ReadonlyArray<ResolvedSource>, StoreError> =>
	Effect.gen(function* () {
		const platformDir = join(args.appDir, "stores", args.platform);
		const families = (Object.keys(DEVICE_FAMILIES) as DeviceFamilyId[]).filter(
			(id) => DEVICE_FAMILIES[id].platform === args.platform,
		);

		const resolved: Array<ResolvedSource> = [];
		for (const locale of args.locales) {
			// A configured locale may name a family this package doesn't model; say so
			// rather than silently uploading nothing.
			for (const configuredFamily of Object.keys(
				args.configured?.[locale] ?? {},
			)) {
				if (!isDeviceFamilyId(configuredFamily)) {
					return yield* new StoreConfigError({
						key: `screenshots.${locale}.${configuredFamily}`,
						message: `unknown device family "${configuredFamily}" — known: ${Object.keys(DEVICE_FAMILIES).join(", ")}`,
					});
				}
			}
			for (const family of families) {
				const dir = dirFor({
					appDir: args.appDir,
					platformDir,
					configured: args.configured,
					locale,
					family,
				});
				const files = yield* resolveScreenshotFiles(dir);
				if (files.length > 0) resolved.push({ locale, family, dir, files });
			}
		}
		return resolved;
	});

const readBytes = (path: string): Effect.Effect<Uint8Array, StoreConfigError> =>
	Effect.tryPromise({
		try: () => readFile(path),
		catch: (cause) =>
			new StoreConfigError({
				key: path,
				message: `could not read ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
			}),
	});

const hashFiles = (args: {
	readonly files: ReadonlyArray<string>;
	readonly algorithm: "md5" | "sha1" | "sha256";
}): Effect.Effect<ReadonlyArray<string>, StoreConfigError> =>
	Effect.forEach(args.files, (file) =>
		readBytes(file).pipe(
			Effect.map((bytes) =>
				createHash(args.algorithm).update(bytes).digest("hex"),
			),
		),
	);

// ---------------------------------------------------------------------------
// Change detection
// ---------------------------------------------------------------------------

/** `unchanged` sets are skipped: the store already shows these exact files in this order. */
export type ScreenshotStatus = "upload" | "unchanged";

export interface ScreenshotSetPlan {
	readonly source: ResolvedSource;
	/** Apple's display type or Play's image type. */
	readonly storeType: string;
	/** How many images the store holds for this set now. */
	readonly live: number;
	readonly status: ScreenshotStatus;
	/** Live images the upload deletes. Both 0 on an `upload` set means only the order changes. */
	readonly remove: number;
	/** Local images the upload sends. */
	readonly add: number;
}

/** Same hashes in the same order. Hex compares case-insensitively; a missing live hash never matches. */
export const sameInOrder = (args: {
	readonly live: ReadonlyArray<string | undefined>;
	readonly local: ReadonlyArray<string>;
}): boolean =>
	args.live.length === args.local.length &&
	args.live.every(
		(hash, i) => hash?.toLowerCase() === args.local[i]?.toLowerCase(),
	);

const statusOf = (matches: boolean): ScreenshotStatus =>
	matches ? "unchanged" : "upload";

// ---------------------------------------------------------------------------
// Apple
// ---------------------------------------------------------------------------

/** The App Store version `space-elevator upload` targets when none is named: the first editable one. */
export const findEditableVersion = (
	ios: AppleStoreConfig,
): Effect.Effect<AppleVersionRef, StoreError, AscClient> =>
	Effect.gen(function* () {
		const appId = yield* resolveAppId(ios);
		// Screenshots hang off a version localization, so they need the same
		// editable version `push` targets — a live version rejects the write.
		const versions = yield* (yield* AscClient).getAppStoreVersions(appId);
		const editable = versions.find((v) =>
			ASC_EDITABLE_STATES.includes(v.attributes.appStoreState ?? ""),
		);
		if (!editable) {
			return yield* new StoreConfigError({
				key: appId,
				message:
					"no editable App Store version to attach screenshots to. " +
					"Run `space-elevator release` to create the next version first.",
			});
		}
		return {
			id: editable.id,
			versionString: editable.attributes.versionString ?? "?",
		};
	});

export interface AppleVersionRef {
	readonly id: string;
	readonly versionString: string;
}

/**
 * How a live Apple set becomes the local files, image by image. Each local file
 * reuses the first unclaimed live screenshot with its MD5; every live screenshot
 * left over is deleted, and every local file without a match is uploaded.
 */
export interface AppleSetDiff {
	/** Live screenshot ids to delete, in live order. */
	readonly remove: ReadonlyArray<string>;
	/** Per local file, the live screenshot id it keeps, or undefined when it uploads. */
	readonly keep: ReadonlyArray<string | undefined>;
	/** True when the live order already matches and nothing is removed or uploaded. */
	readonly unchanged: boolean;
}

/**
 * Only a committed, non-failed asset with a checksum can be kept. That drops
 * leftovers from an interrupted run: AWAITING_UPLOAD (reserved, never committed)
 * and FAILED (shows as a broken image). UPLOAD_COMPLETE is still processing a
 * commit that succeeded, so it is kept.
 */
const reusable = (shot: AscScreenshot): boolean =>
	shot.checksum !== undefined &&
	shot.deliveryState !== "FAILED" &&
	shot.deliveryState !== "AWAITING_UPLOAD";

export const diffAppleSet = (args: {
	readonly live: ReadonlyArray<AscScreenshot>;
	readonly md5s: ReadonlyArray<string>;
}): AppleSetDiff => {
	const claimed = new Set<string>();
	const keep = args.md5s.map((md5) => {
		const match = args.live.find(
			(shot) =>
				!claimed.has(shot.id) &&
				reusable(shot) &&
				shot.checksum?.toLowerCase() === md5.toLowerCase(),
		);
		if (match) claimed.add(match.id);
		return match?.id;
	});
	const remove = args.live
		.filter((shot) => !claimed.has(shot.id))
		.map((shot) => shot.id);
	const unchanged =
		remove.length === 0 &&
		keep.length === args.live.length &&
		keep.every((id, i) => id === args.live[i]?.id);
	return { remove, keep, unchanged };
};

/**
 * Apple refuses to add or remove a set's screenshots while it is still applying
 * a reorder: HTTP 409 "Can't Add/Remove Relationship when reorder Set".
 */
const isSetBusy = (e: StoreError): e is StoreApiError =>
	e._tag === "StoreApiError" && e.status === 409 && /reorder/i.test(e.body);

/** Waits out a set that is busy reordering: 15s apart, about 3 minutes in all. */
export const SET_BUSY_RETRY: Schedule.Schedule<unknown> = Schedule.spaced(
	"15 seconds",
).pipe(Schedule.upTo({ times: 12 }));

/** Which Apple sets would upload vs stay, read-only, one read per localization. */
export const planAppleScreenshots = (args: {
	/** Undefined when there is no version to compare against yet, so everything uploads. */
	readonly versionId: string | undefined;
	readonly sources: ReadonlyArray<ResolvedSource>;
}): Effect.Effect<ReadonlyArray<ScreenshotSetPlan>, StoreError, AscClient> =>
	Effect.gen(function* () {
		const fresh = (source: ResolvedSource): ScreenshotSetPlan => ({
			source,
			storeType: DEVICE_FAMILIES[source.family].storeType,
			live: 0,
			status: "upload",
			remove: 0,
			add: source.files.length,
		});
		if (!args.versionId || args.sources.length === 0)
			return yield* Effect.forEach(args.sources, (source) =>
				APPLE_PLACEMENT_FAMILIES.has(source.family)
					? planApplePlacement({ localizationId: undefined, source })
					: Effect.succeed(fresh(source)),
			);

		const asc = yield* AscClient;
		const localizations = yield* asc.getVersionLocalizations(args.versionId);
		const byLocale = new Map(
			localizations.map((l) => [l.attributes.locale, l.id]),
		);
		const setsOf = setsReader();

		const plans: Array<ScreenshotSetPlan> = [];
		for (const source of args.sources) {
			const localizationId = byLocale.get(source.locale);
			if (APPLE_PLACEMENT_FAMILIES.has(source.family)) {
				plans.push(yield* planApplePlacement({ localizationId, source }));
				continue;
			}
			if (!localizationId) {
				plans.push(fresh(source));
				continue;
			}
			const displayType = DEVICE_FAMILIES[source.family].storeType;
			const sets = yield* setsOf(localizationId);
			const shots =
				sets.find((set) => set.displayType === displayType)?.shots ?? [];
			const md5s = yield* hashFiles({ files: source.files, algorithm: "md5" });
			const diff = diffAppleSet({ live: shots, md5s });
			plans.push({
				source,
				storeType: displayType,
				live: shots.length,
				status: statusOf(diff.unchanged),
				remove: diff.remove.length,
				add: diff.keep.filter((id) => id === undefined).length,
			});
		}
		return plans;
	});

/** Reads each localization's sets once; sources come grouped by locale. */
const setsReader = () => {
	const cache = new Map<string, ReadonlyArray<AscScreenshotSet>>();
	return (localizationId: string) =>
		Effect.gen(function* () {
			const cached = cache.get(localizationId);
			if (cached) return cached;
			const sets = yield* (yield* AscClient).getScreenshotSets(localizationId);
			cache.set(localizationId, sets);
			return sets;
		});
};

export interface AppleSetResult {
	readonly locale: string;
	readonly family: DeviceFamilyId;
	readonly displayType: string;
	readonly removed: number;
	readonly uploaded: number;
	/** Already live with these exact files in this order — nothing written. */
	readonly skipped: boolean;
	/** The set stayed busy reordering, so it was deleted and made again from scratch. */
	readonly recreated?: boolean;
}

export interface AppleUploadResult {
	readonly versionString: string;
	readonly sets: ReadonlyArray<AppleSetResult>;
}

/** Delete, upload, then reorder one set so it shows exactly `files` in order. */
const syncAppleSet = (args: {
	readonly setId: string;
	readonly live: ReadonlyArray<AscScreenshot>;
	readonly files: ReadonlyArray<{
		readonly file: string;
		readonly bytes: Uint8Array;
	}>;
	readonly diff: AppleSetDiff;
	readonly busyRetry: Schedule.Schedule<unknown>;
}): Effect.Effect<
	{ readonly removed: number; readonly uploaded: number },
	StoreError,
	AscClient
> =>
	Effect.gen(function* () {
		const asc = yield* AscClient;
		const whileBusy = <A>(effect: Effect.Effect<A, StoreError>) =>
			Effect.retry(effect, { schedule: args.busyRetry, while: isSetBusy });

		// Deleting first keeps the set under Apple's 10-per-set cap while uploading.
		for (const id of args.diff.remove)
			yield* whileBusy(asc.deleteScreenshot(id));

		const order: Array<string> = [];
		const uploaded: Array<string> = [];
		for (const [i, { file, bytes }] of args.files.entries()) {
			const kept = args.diff.keep[i];
			if (kept) {
				order.push(kept);
				continue;
			}
			const id = yield* whileBusy(
				asc.uploadScreenshot({
					setId: args.setId,
					fileName: basename(file),
					bytes,
				}),
			);
			uploaded.push(id);
			order.push(id);
		}

		// Apple appends uploads after the screenshots it kept, in upload order.
		const removed = new Set(args.diff.remove);
		const appleOrder = [
			...args.live
				.filter((shot) => !removed.has(shot.id))
				.map((shot) => shot.id),
			...uploaded,
		];
		if (order.length > 1 && order.some((id, i) => id !== appleOrder[i])) {
			yield* whileBusy(
				asc.reorderScreenshots({ setId: args.setId, screenshotIds: order }),
			);
		}
		return { removed: args.diff.remove.length, uploaded: uploaded.length };
	});

/**
 * Bring each set whose live screenshots differ from the local files in line,
 * image by image. Targets `version` when given, else the first editable version.
 */
export const uploadAppleScreenshots = (args: {
	readonly ios: AppleStoreConfig;
	readonly sources: ReadonlyArray<ResolvedSource>;
	readonly version?: AppleVersionRef;
	/** Called as each set finishes, skipped or uploaded. */
	readonly onSet?: (set: AppleSetResult) => Effect.Effect<void>;
	/** How long to wait out a set that is busy reordering. Tests shorten it. */
	readonly busyRetry?: Schedule.Schedule<unknown>;
	/** How long to wait for a new search results asset to process. Tests shorten it. */
	readonly processingWait?: Schedule.Schedule<unknown>;
}): Effect.Effect<AppleUploadResult, StoreError, AscClient> =>
	Effect.gen(function* () {
		const asc = yield* AscClient;
		const version = args.version ?? (yield* findEditableVersion(args.ios));
		const busyRetry = args.busyRetry ?? SET_BUSY_RETRY;

		const localizations = yield* asc.getVersionLocalizations(version.id);
		const byLocale = new Map(
			localizations.map((l) => [l.attributes.locale, l.id]),
		);
		const setsOf = setsReader();
		// Read only when a search results asset needs uploading, then once.
		const libraryId = yield* Effect.cached(
			Effect.gen(function* () {
				return yield* asc.getAssetLibraryId(yield* resolveAppId(args.ios));
			}),
		);

		const sets: Array<AppleSetResult> = [];
		const done = (set: AppleSetResult) =>
			Effect.gen(function* () {
				sets.push(set);
				if (args.onSet) yield* args.onSet(set);
			});
		for (const source of args.sources) {
			const localizationId = byLocale.get(source.locale);
			if (!localizationId) {
				return yield* new StoreConfigError({
					key: source.locale,
					message: `App Store version ${version.versionString} has no ${source.locale} localization — run \`store push\` first`,
				});
			}

			const displayType = DEVICE_FAMILIES[source.family].storeType;
			if (APPLE_PLACEMENT_FAMILIES.has(source.family)) {
				const result = yield* syncApplePlacement({
					libraryId,
					localizationId,
					source,
					...(args.processingWait
						? { processingWait: args.processingWait }
						: {}),
				});
				yield* done({
					locale: source.locale,
					family: source.family,
					displayType,
					...result,
				});
				continue;
			}
			const liveSet = (yield* setsOf(localizationId)).find(
				(set) => set.displayType === displayType,
			);
			const live = liveSet?.shots ?? [];
			const files = yield* Effect.forEach(source.files, (file) =>
				readBytes(file).pipe(Effect.map((bytes) => ({ file, bytes }))),
			);
			const md5s = files.map(({ bytes }) =>
				createHash("md5").update(bytes).digest("hex"),
			);
			const diff = diffAppleSet({ live, md5s });
			const entry = {
				locale: source.locale,
				family: source.family,
				displayType,
			};
			if (diff.unchanged) {
				yield* done({ ...entry, removed: 0, uploaded: 0, skipped: true });
				continue;
			}

			const create = asc.createScreenshotSet({
				versionLocalizationId: localizationId,
				displayType,
			});
			const setId = liveSet?.id ?? (yield* create);
			const result = yield* syncAppleSet({
				setId,
				live,
				files,
				diff,
				busyRetry,
			}).pipe(
				// A set left mid-reorder by an interrupted run can stay locked; a new set starts clean.
				Effect.catchIf(isSetBusy, () =>
					Effect.gen(function* () {
						yield* asc.deleteScreenshotSet(setId);
						const freshId = yield* create;
						const fresh = yield* syncAppleSet({
							setId: freshId,
							live: [],
							files,
							diff: diffAppleSet({ live: [], md5s }),
							busyRetry,
						});
						return {
							removed: live.length,
							uploaded: fresh.uploaded,
							recreated: true,
						};
					}),
				),
			);

			yield* done({ ...entry, ...result, skipped: false });
		}

		return { versionString: version.versionString, sets };
	});

// ---------------------------------------------------------------------------
// Google Play
// ---------------------------------------------------------------------------

/**
 * Hashes to compare one live set on: sha256 when Play reports it for every
 * image, else sha1.
 */
const playHashes = (
	images: ReadonlyArray<PlayImage>,
): {
	readonly algorithm: "sha1" | "sha256";
	readonly live: ReadonlyArray<string | undefined>;
} =>
	images.every((i) => i.sha256)
		? { algorithm: "sha256", live: images.map((i) => i.sha256) }
		: { algorithm: "sha1", live: images.map((i) => i.sha1) };

/** Which Play image sets would upload vs stay, read-only (one abandoned edit). */
export const planPlayImages = (args: {
	readonly android: PlayStoreConfig;
	readonly sources: ReadonlyArray<ResolvedSource>;
}): Effect.Effect<ReadonlyArray<ScreenshotSetPlan>, StoreError, PlayClient> =>
	Effect.gen(function* () {
		if (args.sources.length === 0) return [];
		const live = yield* (yield* PlayClient).listImages({
			packageName: args.android.packageName,
			sets: args.sources.map((s) => ({
				language: s.locale,
				imageType: DEVICE_FAMILIES[s.family].storeType,
			})),
		});

		const plans: Array<ScreenshotSetPlan> = [];
		for (const [i, source] of args.sources.entries()) {
			const images = live[i]?.images ?? [];
			const { algorithm, live: liveHashes } = playHashes(images);
			const local = yield* hashFiles({ files: source.files, algorithm });
			const matches = sameInOrder({ live: liveHashes, local });
			plans.push({
				source,
				storeType: DEVICE_FAMILIES[source.family].storeType,
				live: images.length,
				status: statusOf(matches),
				// A Play set that differs is replaced whole.
				remove: matches ? 0 : images.length,
				add: matches ? 0 : source.files.length,
			});
		}
		return plans;
	});

export interface PlaySetProgress {
	readonly language: string;
	readonly imageType: string;
	readonly count: number;
	/** Already live with these exact files in this order — not touched. */
	readonly skipped: boolean;
}

export interface PlayImagesUploadOutcome extends PlayImageUploadResult {
	/** Sets already live with these exact files in this order — not touched. */
	readonly unchanged: ReadonlyArray<{
		readonly language: string;
		readonly imageType: string;
	}>;
}

/** Replace each image set whose live images differ from the local files, in one edit. */
export const uploadPlayImages = (args: {
	readonly android: PlayStoreConfig;
	readonly sources: ReadonlyArray<ResolvedSource>;
	/** Called for each unchanged set up front, then as each changed set lands in the edit. */
	readonly onSet?: (set: PlaySetProgress) => Effect.Effect<void>;
}): Effect.Effect<PlayImagesUploadOutcome, StoreError, PlayClient> =>
	Effect.gen(function* () {
		const plans = yield* planPlayImages(args);
		const unchanged = plans
			.filter((p) => p.status === "unchanged")
			.map((p) => ({ language: p.source.locale, imageType: p.storeType }));
		if (args.onSet) {
			for (const u of unchanged)
				yield* args.onSet({ ...u, count: 0, skipped: true });
		}
		const changed = plans.filter((p) => p.status === "upload");
		if (changed.length === 0)
			return { uploaded: [], committed: false, unchanged };

		const images = [];
		for (const plan of changed) {
			const files = [];
			for (const file of plan.source.files) {
				files.push({ fileName: basename(file), bytes: yield* readBytes(file) });
			}
			images.push({
				language: plan.source.locale,
				imageType: plan.storeType,
				files,
			});
		}

		const { onSet } = args;
		const result = yield* (yield* PlayClient).uploadImages({
			packageName: args.android.packageName,
			images,
			onSet: onSet && ((u) => onSet({ ...u, skipped: false })),
		});
		return { ...result, unchanged };
	});
