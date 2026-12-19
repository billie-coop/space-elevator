import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigProvider, Effect, Layer, Schedule } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { AppleAuthLive } from "../../src/auth/AppleAuth";
import { type AscClient, AscClientLive } from "../../src/clients/AscClient";
import {
	HttpClientTest,
	type HttpRequest,
	type HttpResponse,
} from "../../src/http/HttpClient";
import { inspectAppleScreenshots } from "../../src/ops/screenshots-live";
import {
	planAppleScreenshots,
	type ResolvedSource,
	uploadAppleScreenshots,
} from "../../src/ops/screenshots-upload";
import type { AppleStoreConfig } from "../../src/schema/store-config";

const ec = generateKeyPairSync("ec", {
	namedCurve: "P-256",
	privateKeyEncoding: { type: "pkcs8", format: "pem" },
	publicKeyEncoding: { type: "spki", format: "pem" },
});
const configProvider = ConfigProvider.fromEnv({
	env: {
		APP_STORE_CONNECT_ISSUER_ID: "issuer-123",
		APP_STORE_CONNECT_KEY_ID: "KEY123ABC9",
		APP_STORE_CONNECT_PRIVATE_KEY: ec.privateKey,
	},
});

const API = "https://api.appstoreconnect.apple.com";
const TYPE = "APP_STORE_SEARCH_RESULTS_ASSET";
const json = (status: number, body: unknown): HttpResponse => ({
	status,
	body: JSON.stringify(body),
});
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const nameFor = (content: string) => `search-results ${md5(content)}`;

interface Image {
	readonly id: string;
	readonly referenceName: string;
	state: string;
	readonly stateDetails?: ReadonlyArray<{ readonly message: string }>;
}
interface Placement {
	readonly id: string;
	readonly localizationId: string;
	readonly imageId: string;
}

/**
 * A stateful App Store Connect with one editable version (en-US and de-DE), an
 * asset library and its placements. A new image processes into `processedState`
 * after `processingReads` reads.
 */
const makeBackend = (opts: {
	readonly images?: ReadonlyArray<Image>;
	readonly placements?: ReadonlyArray<Placement>;
	readonly processedState?: string;
	readonly processingReads?: number;
	readonly stateDetails?: ReadonlyArray<{ readonly message: string }>;
}) => {
	const calls: Array<{ method: string; url: string; body?: unknown }> = [];
	const images = new Map((opts.images ?? []).map((i) => [i.id, { ...i }]));
	const placements = [...(opts.placements ?? [])];
	const reads = new Map<string, number>();
	let next = 0;

	const imageJson = (image: Image) => ({
		type: "appAssetLibraryImages",
		id: image.id,
		attributes: {
			referenceName: image.referenceName,
			state: image.state,
			stateDetails: image.stateDetails ?? null,
		},
	});

	const handler = (req: HttpRequest): HttpResponse => {
		const body =
			typeof req.body === "string" ? JSON.parse(req.body) : undefined;
		calls.push({ method: req.method, url: req.url, body });
		const url = new URL(req.url);
		const path = url.pathname;
		const m = req.method;

		if (
			m === "GET" &&
			path === "/v1/appStoreVersions/ver-next/appStoreVersionLocalizations"
		)
			return json(200, {
				data: [
					{ id: "vloc-en", attributes: { locale: "en-US" } },
					{ id: "vloc-de", attributes: { locale: "de-DE" } },
				],
			});
		if (m === "GET" && path === "/v1/apps/app-1/assetLibrary")
			return json(200, { data: { type: "appAssetLibraries", id: "lib-1" } });

		const placementsOf =
			/^\/v1\/appStoreVersionLocalizations\/([^/]+)\/placements$/.exec(path);
		if (m === "GET" && placementsOf) {
			expect(url.searchParams.get("filter[placementType]")).toBe(TYPE);
			const mine = placements.filter(
				(p) => p.localizationId === placementsOf[1],
			);
			return json(200, {
				data: mine.map((p) => ({
					type: "appAssetLibraryPlacements",
					id: p.id,
					attributes: {
						placementType: TYPE,
						state: "PARENT_PREPARE_FOR_SUBMISSION",
					},
					relationships: {
						image: { data: { type: "appAssetLibraryImages", id: p.imageId } },
					},
				})),
				included: mine.flatMap((p) => {
					const image = images.get(p.imageId);
					return image ? [imageJson(image)] : [];
				}),
				links: {},
			});
		}
		if (m === "GET" && path === "/v1/appAssetLibraries/lib-1/images") {
			const wanted = url.searchParams.get("filter[referenceName]");
			return json(200, {
				data: [...images.values()]
					.filter((i) => i.referenceName === wanted)
					.map(imageJson),
				links: {},
			});
		}
		if (m === "POST" && path === "/v1/appAssetLibraryImages") {
			const id = `img-new-${++next}`;
			images.set(id, {
				id,
				referenceName: body.data.attributes.referenceName,
				state: "AWAITING_UPLOAD",
			});
			return json(201, {
				data: {
					id,
					attributes: {
						uploadOperations: [
							{
								method: "PUT",
								url: "https://upload.example/part",
								offset: 0,
								length: body.data.attributes.fileSize,
								requestHeaders: [{ name: "Content-Type", value: "image/png" }],
							},
						],
					},
				},
			});
		}
		if (m === "PUT" && req.url.startsWith("https://upload.example/"))
			return { status: 200, body: "" };
		const imageId = /^\/v1\/appAssetLibraryImages\/([^/]+)$/.exec(path)?.[1];
		if (m === "PATCH" && imageId) {
			const image = images.get(imageId);
			if (image) image.state = "UPLOAD_COMPLETE";
			return json(200, {});
		}
		if (m === "GET" && imageId) {
			const image = images.get(imageId);
			if (!image) return json(404, {});
			const n = (reads.get(imageId) ?? 0) + 1;
			reads.set(imageId, n);
			if (
				image.state === "UPLOAD_COMPLETE" &&
				n > (opts.processingReads ?? 0)
			) {
				image.state = opts.processedState ?? "PREPARE_FOR_SUBMISSION";
				return json(200, {
					data: imageJson({ ...image, stateDetails: opts.stateDetails ?? [] }),
				});
			}
			return json(200, { data: imageJson(image) });
		}
		if (m === "POST" && path === "/v1/appAssetLibraryPlacements") {
			const id = `pl-new-${++next}`;
			placements.push({
				id,
				localizationId:
					body.data.relationships.appStoreVersionLocalization.data.id,
				imageId: body.data.relationships.image.data.id,
			});
			return json(201, { data: { id } });
		}
		const placementId = /^\/v1\/appAssetLibraryPlacements\/([^/]+)$/.exec(
			path,
		)?.[1];
		if (m === "DELETE" && placementId) {
			const i = placements.findIndex((p) => p.id === placementId);
			if (i >= 0) placements.splice(i, 1);
			return { status: 204, body: "" };
		}
		if (m === "GET" && path === "/v1/apps/app-1/appStoreVersions")
			return json(200, {
				data: [
					{
						id: "ver-next",
						attributes: {
							versionString: "1.40.0",
							appStoreState: "PREPARE_FOR_SUBMISSION",
						},
					},
				],
			});
		if (m === "GET" && path.endsWith("/appScreenshotSets"))
			return json(200, { data: [], included: [] });
		return json(404, { error: `unhandled ${m} ${req.url}` });
	};

	/** The writes, as `METHOD path`, without the byte upload. */
	const writes = () =>
		calls
			.filter(
				(c) =>
					c.method !== "GET" && !c.url.startsWith("https://upload.example/"),
			)
			.map((c) => `${c.method} ${c.url.replace(API, "")}`);

	return { calls, handler, placements, images, writes };
};

const run = <A, E>(
	program: Effect.Effect<A, E, AscClient>,
	handler: (req: HttpRequest) => HttpResponse,
): Promise<A> =>
	Effect.runPromise(
		program.pipe(
			Effect.provide(
				AscClientLive.pipe(
					Layer.provideMerge(AppleAuthLive),
					Layer.provideMerge(HttpClientTest(handler)),
				),
			),
			Effect.provideService(ConfigProvider.ConfigProvider, configProvider),
		),
	);

const ios: AppleStoreConfig = {
	bundleId: "com.example.app",
	appId: "app-1",
	locales: { "en-US": { name: "Example App", description: "An example" } },
};
const version = { id: "ver-next", versionString: "1.40.0" };

const dirWith = (files: Record<string, string>): string => {
	const dir = mkdtempSync(join(tmpdir(), "search-results-"));
	for (const [name, content] of Object.entries(files))
		writeFileSync(join(dir, name), content);
	return dir;
};
const source = (
	locale: string,
	files: Record<string, string>,
): ResolvedSource => {
	const dir = dirWith(files);
	return {
		locale,
		family: "search-results",
		dir,
		files: Object.keys(files).map((name) => join(dir, name)),
	};
};

const upload = (
	handler: (req: HttpRequest) => HttpResponse,
	sources: ReadonlyArray<ResolvedSource>,
) =>
	run(
		uploadAppleScreenshots({
			ios,
			sources,
			version,
			processingWait: Schedule.recurs(5),
		}),
		handler,
	);

describe("search results asset", () => {
	it("uploads into the asset library and places it on the localization", async () => {
		const backend = makeBackend({ processingReads: 2 });
		const en = source("en-US", { "search-results.png": "art" });

		const plans = await run(
			planAppleScreenshots({ versionId: "ver-next", sources: [en] }),
			backend.handler,
		);
		expect(
			plans.map((p) => [p.storeType, p.status, p.live, p.remove, p.add]),
		).toEqual([[TYPE, "upload", 0, 0, 1]]);
		expect(backend.writes()).toEqual([]);

		const result = await upload(backend.handler, [en]);
		expect(result.sets).toEqual([
			{
				locale: "en-US",
				family: "search-results",
				displayType: TYPE,
				removed: 0,
				uploaded: 1,
				skipped: false,
			},
		]);
		expect(backend.writes()).toEqual([
			"POST /v1/appAssetLibraryImages",
			"PATCH /v1/appAssetLibraryImages/img-new-1",
			"POST /v1/appAssetLibraryPlacements",
		]);

		const [reserve, commit, place] = backend.calls.filter(
			(c) => c.method === "POST" || c.method === "PATCH",
		);
		expect(reserve?.body).toEqual({
			data: {
				type: "appAssetLibraryImages",
				attributes: {
					category: "CREATIVE_ASSETS",
					fileName: "search-results.png",
					fileSize: 3,
					referenceName: nameFor("art"),
				},
				relationships: {
					assetLibrary: { data: { type: "appAssetLibraries", id: "lib-1" } },
				},
			},
		});
		// Asset library commits take `uploaded` alone, no checksum.
		expect(commit?.body).toEqual({
			data: {
				type: "appAssetLibraryImages",
				id: "img-new-1",
				attributes: { uploaded: true },
			},
		});
		expect(place?.body).toEqual({
			data: {
				type: "appAssetLibraryPlacements",
				attributes: { placementType: TYPE, placementGroup: "DEFAULT_PROFILE" },
				relationships: {
					image: { data: { type: "appAssetLibraryImages", id: "img-new-1" } },
					appStoreVersionLocalization: {
						data: { type: "appStoreVersionLocalizations", id: "vloc-en" },
					},
				},
			},
		});
		// It waited for processing before placing.
		const lastImageRead = backend.calls.findLastIndex(
			(c) =>
				c.method === "GET" &&
				c.url.includes("/appAssetLibraryImages/img-new-1"),
		);
		const placed = backend.calls.findIndex((c) =>
			c.url.endsWith("/appAssetLibraryPlacements"),
		);
		expect(lastImageRead).toBeLessThan(placed);
		expect(backend.placements).toEqual([
			{ id: "pl-new-2", localizationId: "vloc-en", imageId: "img-new-1" },
		]);
	});

	it("skips a localization that already shows this file", async () => {
		const backend = makeBackend({
			images: [
				{ id: "img-1", referenceName: nameFor("art"), state: "APPROVED" },
			],
			placements: [{ id: "pl-1", localizationId: "vloc-en", imageId: "img-1" }],
		});
		const en = source("en-US", { "search-results.png": "art" });
		const plans = await run(
			planAppleScreenshots({ versionId: "ver-next", sources: [en] }),
			backend.handler,
		);
		expect(plans.map((p) => [p.status, p.live])).toEqual([["unchanged", 1]]);

		const result = await upload(backend.handler, [en]);
		expect(result.sets[0]).toMatchObject({
			skipped: true,
			removed: 0,
			uploaded: 0,
		});
		expect(backend.writes()).toEqual([]);
	});

	it("replaces a different image, reusing the library copy another locale uploaded", async () => {
		const backend = makeBackend({
			images: [
				{ id: "img-old", referenceName: nameFor("old"), state: "APPROVED" },
			],
			placements: [
				{ id: "pl-en", localizationId: "vloc-en", imageId: "img-old" },
				{ id: "pl-de", localizationId: "vloc-de", imageId: "img-old" },
			],
		});
		const en = source("en-US", { "search-results.png": "new" });
		const de = source("de-DE", { "suche.png": "new" });

		const plans = await run(
			planAppleScreenshots({ versionId: "ver-next", sources: [en, de] }),
			backend.handler,
		);
		expect(plans.map((p) => [p.status, p.remove, p.add])).toEqual([
			["upload", 1, 1],
			["upload", 1, 1],
		]);

		const result = await upload(backend.handler, [en, de]);
		expect(result.sets.map((s) => [s.locale, s.removed, s.uploaded])).toEqual([
			["en-US", 1, 1],
			["de-DE", 1, 0],
		]);
		expect(backend.writes()).toEqual([
			"POST /v1/appAssetLibraryImages",
			"PATCH /v1/appAssetLibraryImages/img-new-1",
			"DELETE /v1/appAssetLibraryPlacements/pl-en",
			"POST /v1/appAssetLibraryPlacements",
			"DELETE /v1/appAssetLibraryPlacements/pl-de",
			"POST /v1/appAssetLibraryPlacements",
		]);
		expect(
			backend.placements.map((p) => [p.localizationId, p.imageId]),
		).toEqual([
			["vloc-en", "img-new-1"],
			["vloc-de", "img-new-1"],
		]);
		// The library is read once for the run.
		expect(
			backend.calls.filter((c) => c.url.endsWith("/assetLibrary")),
		).toHaveLength(1);
	});

	it("uploads again when the library copy failed processing", async () => {
		const backend = makeBackend({
			images: [
				{ id: "img-bad", referenceName: nameFor("art"), state: "FAILED" },
			],
		});
		await upload(backend.handler, [source("en-US", { "a.png": "art" })]);
		expect(backend.writes()).toEqual([
			"POST /v1/appAssetLibraryImages",
			"PATCH /v1/appAssetLibraryImages/img-new-1",
			"POST /v1/appAssetLibraryPlacements",
		]);
	});

	it("stops with Apple's reason when processing fails, placing nothing", async () => {
		const backend = makeBackend({
			placements: [
				{ id: "pl-1", localizationId: "vloc-en", imageId: "img-gone" },
			],
			processedState: "FAILED",
			stateDetails: [{ message: "Image has an alpha channel" }],
		});
		const error = await run(
			uploadAppleScreenshots({
				ios,
				sources: [source("en-US", { "a.png": "art" })],
				version,
				processingWait: Schedule.recurs(5),
			}).pipe(Effect.flip),
			backend.handler,
		);
		expect(error._tag).toBe("StoreConfigError");
		expect(error.message).toContain("Image has an alpha channel");
		expect(error.message).toContain("3840 × 2560");
		expect(backend.placements.map((p) => p.id)).toEqual(["pl-1"]);
	});

	it("refuses a folder with more than one image", async () => {
		const backend = makeBackend({});
		const error = await run(
			planAppleScreenshots({
				versionId: "ver-next",
				sources: [source("en-US", { "a.png": "a", "b.png": "b" })],
			}).pipe(Effect.flip),
			backend.handler,
		);
		expect(error.message).toContain("one image per locale");
	});

	it("is counted by `screenshots`", async () => {
		const backend = makeBackend({
			images: [
				{ id: "img-1", referenceName: nameFor("art"), state: "APPROVED" },
			],
			placements: [{ id: "pl-1", localizationId: "vloc-en", imageId: "img-1" }],
		});
		const live = await run(inspectAppleScreenshots("app-1"), backend.handler);
		expect(live).toEqual([{ displayType: TYPE, count: 1 }]);
	});
});
