import { Effect } from "effect";
import { AscClient } from "../clients/AscClient";
import { PlayClient, type PlayImageCount } from "../clients/PlayClient";
import type { StoreError } from "../errors";
import {
	APPLE_PLACEMENT_FAMILIES,
	DEVICE_FAMILIES,
} from "../schema/store-config";

/** Live, on-store screenshot/graphic state (counts) — for drift + coverage checks. */

export interface AppleScreenshotState {
	readonly displayType: string;
	readonly count: number;
}

const APPLE_LIVE_STATES = ["READY_FOR_SALE", "PENDING_DEVELOPER_RELEASE"];

export const inspectAppleScreenshots = (
	appId: string,
	locale = "en-US",
): Effect.Effect<ReadonlyArray<AppleScreenshotState>, StoreError, AscClient> =>
	Effect.gen(function* () {
		const asc = yield* AscClient;
		const versions = yield* asc.getAppStoreVersions(appId);
		const version =
			versions.find((v) =>
				APPLE_LIVE_STATES.includes(v.attributes.appStoreState ?? ""),
			) ?? versions[0];
		if (!version) return [];

		const locs = yield* asc.getVersionLocalizations(version.id);
		const loc = locs.find((l) => l.attributes.locale === locale) ?? locs[0];
		if (!loc) return [];

		const sets = yield* asc.getScreenshotSets(loc.id);
		const placements = yield* Effect.forEach(
			[...APPLE_PLACEMENT_FAMILIES],
			(family) =>
				asc
					.getPlacements({
						versionLocalizationId: loc.id,
						placementType: DEVICE_FAMILIES[family].storeType,
					})
					.pipe(
						Effect.map((live) => ({
							displayType: DEVICE_FAMILIES[family].storeType,
							count: live.length,
						})),
					),
		);
		return [
			...sets.map((s) => ({
				displayType: s.displayType,
				count: s.shots.length,
			})),
			...placements.filter((p) => p.count > 0),
		];
	});

export const inspectPlayImages = (
	packageName: string,
	locale = "en-US",
): Effect.Effect<ReadonlyArray<PlayImageCount>, StoreError, PlayClient> =>
	Effect.gen(function* () {
		return yield* (yield* PlayClient).getImages(packageName, locale);
	});
