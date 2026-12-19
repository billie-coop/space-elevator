import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { resolveSources } from "../../src/ops/screenshots-upload";
import {
	loadAppleStoreConfig,
	loadPlayStoreConfig,
	loadStoreWorkspace,
	writeAppleStoreConfig,
	writePlayStoreConfig,
} from "../../src/schema/load";
import {
	familySizes,
	resolveScreenshotFiles,
	screenshotDir,
} from "../../src/schema/screenshots";
import {
	type AppleStoreConfig as AppleConfig,
	AppleStoreConfig,
	DEVICE_FAMILIES,
	PlayStoreConfig,
} from "../../src/schema/store-config";

/** A workspace with both stores' files, written to a temp app dir. */
const makeWorkspace = async (): Promise<string> => {
	const appDir = await mkdtemp(join(tmpdir(), "space-elevator-workspace-"));
	await Effect.runPromise(
		writeAppleStoreConfig(appDir, {
			bundleId: "com.example.app",
			primaryCategory: "BUSINESS",
			locales: {
				"en-US": { name: "Example App", description: "An example app." },
			},
		}),
	);
	await Effect.runPromise(
		writePlayStoreConfig(appDir, {
			packageName: "com.example.app",
			category: "BUSINESS",
			locales: {
				"en-US": {
					title: "Example App",
					shortDescription: "An example app.",
					fullDescription: "An example app.",
				},
			},
		}),
	);
	return appDir;
};

describe("stores/ workspace", () => {
	it("loads + validates both platform files", async () => {
		const ws = await Effect.runPromise(
			loadStoreWorkspace(await makeWorkspace()),
		);
		expect(ws.ios?.bundleId).toBe("com.example.app");
		expect(ws.android?.packageName).toBe("com.example.app");
		expect(ws.ios?.locales["en-US"]?.name).toBe("Example App");
		expect(ws.android?.locales["en-US"]?.shortDescription).toBe(
			"An example app.",
		);
	});

	it("loads each platform individually", async () => {
		const appDir = await makeWorkspace();
		const ios = await Effect.runPromise(loadAppleStoreConfig(appDir));
		const android = await Effect.runPromise(loadPlayStoreConfig(appDir));
		expect(ios.primaryCategory).toBe("BUSINESS");
		expect(android.category).toBe("BUSINESS");
	});
});

describe("validation", () => {
	it("rejects an Apple name over 30 chars", async () => {
		const bad = {
			bundleId: "a.b.c",
			locales: {
				"en-US": {
					name: "This app name is far too long for the App Store",
					description: "ok",
				},
			},
		};
		const err = await Effect.runPromise(
			Schema.decodeEffect(AppleStoreConfig)(bad).pipe(Effect.flip),
		);
		expect(err.message).toContain("Apple app name must be ≤ 30 characters");
	});

	it("rejects a Play short description over 80 chars", async () => {
		const bad = {
			packageName: "a.b.c",
			locales: {
				"en-US": {
					title: "ok",
					shortDescription: "x".repeat(81),
					fullDescription: "ok",
				},
			},
		};
		const err = await Effect.runPromise(
			Schema.decodeEffect(PlayStoreConfig)(bad).pipe(Effect.flip),
		);
		expect(err.message).toContain(
			"Play short description must be ≤ 80 characters",
		);
	});
});

describe("write/read round-trip", () => {
	it("writes stores/ios/metadata.json and reads it back", async () => {
		const dir = await mkdtemp(join(tmpdir(), "space-elevator-ws-"));
		const config: AppleConfig = {
			bundleId: "com.example.app",
			appId: "123",
			locales: { "en-US": { name: "Example App", description: "Hi" } },
		};
		await Effect.runPromise(writeAppleStoreConfig(dir, config));
		const back = await Effect.runPromise(loadAppleStoreConfig(dir));
		expect(back).toEqual(config);
	});
});

describe("screenshots", () => {
	it("builds the conventional <platformDir>/screenshots/<locale>/<family> path", () => {
		const dir = screenshotDir({
			platformDir: "/app/stores/ios",
			locale: "en-US",
			deviceFamily: "iphone-6.9",
		});
		expect(dir).toBe("/app/stores/ios/screenshots/en-US/iphone-6.9");
	});

	it("sorts images by filename and ignores non-images", async () => {
		const dir = await mkdtemp(join(tmpdir(), "space-elevator-shots-"));
		await writeFile(join(dir, "03-c.png"), "x");
		await writeFile(join(dir, "01-a.png"), "x");
		await writeFile(join(dir, "02-b.png"), "x");
		await writeFile(join(dir, "notes.txt"), "x");
		const files = await Effect.runPromise(resolveScreenshotFiles(dir));
		expect(files.map((f) => f.split("/").pop())).toEqual([
			"01-a.png",
			"02-b.png",
			"03-c.png",
		]);
	});

	it("returns [] for a missing directory", async () => {
		const files = await Effect.runPromise(
			resolveScreenshotFiles("/nope/does/not/exist"),
		);
		expect(files).toEqual([]);
	});
});

describe("iPhone Duo family", () => {
	it("maps both displays, either way up, to one App Store Connect set", () => {
		expect(DEVICE_FAMILIES["iphone-duo"].storeType).toBe("APP_IPHONE_DUO");
		expect(familySizes("iphone-duo")).toEqual([
			{ width: 1398, height: 2034 },
			{ width: 2034, height: 1398 },
			{ width: 2007, height: 2853 },
			{ width: 2853, height: 2007 },
		]);
	});
});

describe("Apple Watch families", () => {
	it("map to App Store Connect watch display types with both case sizes", () => {
		expect(DEVICE_FAMILIES["watch-ultra"].storeType).toBe("APP_WATCH_ULTRA");
		expect(DEVICE_FAMILIES["watch-series-10"].storeType).toBe(
			"APP_WATCH_SERIES_10",
		);
		expect(DEVICE_FAMILIES["watch-series-7"].storeType).toBe(
			"APP_WATCH_SERIES_7",
		);
		expect(DEVICE_FAMILIES["watch-series-4"].storeType).toBe(
			"APP_WATCH_SERIES_4",
		);
		expect(DEVICE_FAMILIES["watch-series-3"].storeType).toBe(
			"APP_WATCH_SERIES_3",
		);
		expect(familySizes("watch-ultra")).toEqual([
			{ width: 410, height: 502 },
			{ width: 422, height: 514 },
		]);
		expect(familySizes("watch-series-3")).toEqual([
			{ width: 312, height: 390 },
			{ width: 272, height: 340 },
		]);
		expect(familySizes("phone")).toEqual([]);
	});

	it("resolve from the conventional folder and from a configured one, after the iPhone set", async () => {
		const appDir = await mkdtemp(join(tmpdir(), "space-elevator-watch-"));
		const iphone = join(appDir, "stores/ios/screenshots/en-US/iphone-6.9");
		const ultra = join(appDir, "stores/ios/screenshots/en-US/watch-ultra");
		const series10 = join(appDir, "store/watch-10");
		for (const dir of [iphone, ultra, series10]) {
			await mkdir(dir, { recursive: true });
			await writeFile(join(dir, "01.png"), "x");
		}
		const sources = await Effect.runPromise(
			resolveSources({
				appDir,
				platform: "ios",
				locales: ["en-US"],
				configured: { "en-US": { "watch-series-10": "store/watch-10" } },
			}),
		);
		expect(sources.map((s) => [s.family, s.dir])).toEqual([
			["iphone-6.9", iphone],
			["watch-ultra", ultra],
			["watch-series-10", series10],
		]);
	});

	it("include the search results asset folder", async () => {
		const appDir = await mkdtemp(join(tmpdir(), "space-elevator-search-"));
		const dir = join(appDir, "stores/ios/screenshots/en-US/search-results");
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, "search-results.png"), "x");
		const sources = await Effect.runPromise(
			resolveSources({
				appDir,
				platform: "ios",
				locales: ["en-US"],
				configured: undefined,
			}),
		);
		expect(sources.map((s) => [s.family, s.dir])).toEqual([
			["search-results", dir],
		]);
		expect(DEVICE_FAMILIES["search-results"].storeType).toBe(
			"APP_STORE_SEARCH_RESULTS_ASSET",
		);
	});

	it("are not offered to Play", async () => {
		const appDir = await mkdtemp(join(tmpdir(), "space-elevator-watch-play-"));
		const dir = join(appDir, "stores/android/screenshots/en-US/watch-ultra");
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, "01.png"), "x");
		const sources = await Effect.runPromise(
			resolveSources({
				appDir,
				platform: "android",
				locales: ["en-US"],
				configured: undefined,
			}),
		);
		expect(sources).toEqual([]);
	});
});

describe("Apple-only workspace", () => {
	it("loads with no stores/android and keeps versionFile", async () => {
		const appDir = await mkdtemp(join(tmpdir(), "space-elevator-apple-only-"));
		const config: AppleConfig = {
			bundleId: "com.example.app",
			versionFile: "../core/build.zig.zon",
			locales: {
				"en-US": { name: "Example App", description: "An example app." },
			},
		};
		await Effect.runPromise(writeAppleStoreConfig(appDir, config));
		const ws = await Effect.runPromise(loadStoreWorkspace(appDir));
		expect(ws.android).toBeUndefined();
		expect(ws.ios?.versionFile).toBe("../core/build.zig.zon");
	});

	it("rejects a versionFile that is not a .zig.zon", async () => {
		const err = await Effect.runPromise(
			Schema.decodeEffect(AppleStoreConfig)({
				bundleId: "a.b.c",
				versionFile: "package.json",
				locales: {},
			}).pipe(Effect.flip),
		);
		expect(err.message).toContain("versionFile must be a .zig.zon file");
	});
});
