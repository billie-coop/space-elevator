import { Effect } from 'effect';
import { type AscAppInfoLocalization, AscClient, type AscReviewDetail } from '../clients/AscClient';
import { PlayClient } from '../clients/PlayClient';
import { StoreConfigError, type StoreError } from '../errors';
import { loadStoreWorkspace, writeAppleStoreConfig, writePlayStoreConfig } from '../schema/load';
import type {
  AppleListing,
  AppleReviewDetail,
  AppleStoreConfig,
  PlayListing,
  PlayStoreConfig,
} from '../schema/store-config';

/** null / '' → undefined, so optional fields stay out of the JSON when empty. */
const clean = (value: string | null | undefined): string | undefined =>
  value == null || value === '' ? undefined : value;

const opt = (key: string, value: string | undefined) => (value ? { [key]: value } : {});

const cleanReview = (d: AscReviewDetail): AppleReviewDetail => ({
  ...opt('contactFirstName', clean(d.contactFirstName)),
  ...opt('contactLastName', clean(d.contactLastName)),
  ...opt('contactPhone', clean(d.contactPhone)),
  ...opt('contactEmail', clean(d.contactEmail)),
  ...(typeof d.demoAccountRequired === 'boolean'
    ? { demoAccountRequired: d.demoAccountRequired }
    : {}),
  ...opt('demoAccountName', clean(d.demoAccountName)),
  // demoAccountPassword is never pulled: it's a live credential and would land in git.
  ...opt('notes', clean(d.notes)),
});

const APPLE_LIVE_STATES = ['READY_FOR_SALE', 'PENDING_DEVELOPER_RELEASE'];

/**
 * Read the live Apple listing into an AppleStoreConfig. `existing` supplies the
 * bundleId to look up and carries over fields the API doesn't return here
 * (appId is refreshed; categories are preserved).
 */
export const pullApple = (
  existing: AppleStoreConfig,
): Effect.Effect<AppleStoreConfig, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;

    const app = yield* asc.getAppByBundleId(existing.bundleId);
    if (!app) {
      return yield* new StoreConfigError({
        key: existing.bundleId,
        message: `no App Store Connect app found for bundleId ${existing.bundleId}`,
      });
    }

    const versions = yield* asc.getAppStoreVersions(app.id);
    const version =
      versions.find((v) => APPLE_LIVE_STATES.includes(v.attributes.appStoreState ?? '')) ??
      versions[0];
    if (!version) {
      return yield* new StoreConfigError({
        key: app.id,
        message: `app ${app.id} has no App Store versions`,
      });
    }

    // An app has more than one appInfo. `pull` records what is PUBLISHED, so it
    // wants the live one — the mirror image of `push`, which needs the editable
    // one because name/subtitle are read-only once live. Same data, opposite
    // choice, which is why neither shares the other's list of states.
    const appInfos = yield* asc.getAppInfos(app.id);
    const appInfo =
      appInfos.find((info) => APPLE_LIVE_STATES.includes(info.appStoreState ?? '')) ?? appInfos[0];

    const [versionLocs, appInfoLocs, categories, reviewDetailRaw] = yield* Effect.all([
      asc.getVersionLocalizations(version.id),
      appInfo
        ? asc.getAppInfoLocalizationsFor(appInfo.id)
        : Effect.succeed([] as ReadonlyArray<AscAppInfoLocalization>),
      asc.getCategories(app.id),
      asc.getAppReviewDetail(version.id),
    ]);

    const nameByLocale = new Map(appInfoLocs.map((l) => [l.attributes.locale, l.attributes]));

    const locales: Record<string, AppleListing> = {};
    for (const loc of versionLocs) {
      const a = loc.attributes;
      const info = nameByLocale.get(a.locale);
      locales[a.locale] = {
        name: clean(info?.name) ?? clean(app.attributes.name) ?? a.locale,
        ...opt('subtitle', clean(info?.subtitle)),
        description: a.description ?? '',
        ...opt('keywords', clean(a.keywords)),
        ...opt('promotionalText', clean(a.promotionalText)),
        ...opt('whatsNew', clean(a.whatsNew)),
        ...opt('marketingUrl', clean(a.marketingUrl)),
        ...opt('supportUrl', clean(a.supportUrl)),
        ...opt('privacyPolicyUrl', clean(info?.privacyPolicyUrl)),
        ...opt('privacyPolicyText', clean(info?.privacyPolicyText)),
      };
    }

    const primaryCategory = categories.primaryCategory ?? existing.primaryCategory;
    const secondaryCategory = categories.secondaryCategory ?? existing.secondaryCategory;
    const review = reviewDetailRaw ? cleanReview(reviewDetailRaw) : existing.review;
    const copyright = clean(version.attributes.copyright);

    return {
      bundleId: existing.bundleId,
      appId: app.id,
      ...opt('primaryCategory', primaryCategory),
      ...opt('secondaryCategory', secondaryCategory),
      ...opt('copyright', copyright),
      ...(review && Object.keys(review).length ? { review } : {}),
      // Local-only config, or settings pull doesn't read: carried over, or a
      // pull would silently delete them.
      ...(existing.versionFile ? { versionFile: existing.versionFile } : {}),
      ...(existing.contentRights ? { contentRights: existing.contentRights } : {}),
      ...(existing.price ? { price: existing.price } : {}),
      ...(existing.availability ? { availability: existing.availability } : {}),
      ...(existing.ageRating ? { ageRating: existing.ageRating } : {}),
      ...(existing.screenshots ? { screenshots: existing.screenshots } : {}),
      locales,
    };
  });

/** Read the live Play listing into a PlayStoreConfig. */
export const pullPlay = (
  existing: PlayStoreConfig,
): Effect.Effect<PlayStoreConfig, StoreError, PlayClient> =>
  Effect.gen(function* () {
    const play = yield* PlayClient;
    const [listings, details] = yield* Effect.all([
      play.getListings(existing.packageName),
      play.getDetails(existing.packageName),
    ]);

    const locales: Record<string, PlayListing> = {};
    for (const l of listings) {
      locales[l.language] = {
        title: clean(l.title) ?? '',
        shortDescription: clean(l.shortDescription) ?? '',
        fullDescription: clean(l.fullDescription) ?? '',
        ...opt('video', clean(l.video)),
      };
    }

    return {
      packageName: existing.packageName,
      ...opt('category', existing.category),
      ...opt('reportsBucket', existing.reportsBucket),
      ...opt('defaultLanguage', clean(details.defaultLanguage)),
      ...opt('contactEmail', clean(details.contactEmail)),
      ...opt('contactWebsite', clean(details.contactWebsite)),
      ...opt('contactPhone', clean(details.contactPhone)),
      // See pullApple — local-only, would otherwise be dropped on every pull.
      ...(existing.screenshots ? { screenshots: existing.screenshots } : {}),
      locales,
    };
  });

export interface PullResult {
  readonly ios?: AppleStoreConfig;
  readonly android?: PlayStoreConfig;
}

/**
 * Pull every platform present in `<app>/stores/` from the live stores and
 * overwrite its `metadata.json` — making local the baseline. Identity
 * (bundleId/packageName) must already exist in the files; everything else is
 * replaced with live data.
 */
export const pullWorkspace = (
  appDir: string,
  opts: { readonly apple?: boolean; readonly android?: boolean } = {},
): Effect.Effect<PullResult, StoreError, AscClient | PlayClient> =>
  Effect.gen(function* () {
    const { apple = true, android = true } = opts;
    const ws = yield* loadStoreWorkspace(appDir);
    const result: { ios?: AppleStoreConfig; android?: PlayStoreConfig } = {};

    if (ws.ios && apple) {
      const ios = yield* pullApple(ws.ios);
      yield* writeAppleStoreConfig(appDir, ios);
      result.ios = ios;
    }
    if (ws.android && android) {
      const android = yield* pullPlay(ws.android);
      yield* writePlayStoreConfig(appDir, android);
      result.android = android;
    }
    return result;
  });
