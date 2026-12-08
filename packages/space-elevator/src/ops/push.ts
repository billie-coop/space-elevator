import { Effect } from 'effect';
import {
  type AppInfoLocalizationAttributes,
  AscClient,
  type AscVersionLocalization,
  type ReviewDetailAttributes,
  type VersionLocalizationAttributes,
} from '../clients/AscClient';
import {
  PlayClient,
  type PlayDetails,
  type PlayListingWrite,
  type PlayPushResult,
} from '../clients/PlayClient';
import { StoreConfigError, type StoreError } from '../errors';
import type {
  AppleAvailability,
  ApplePrice,
  AppleStoreConfig,
  PlayStoreConfig,
} from '../schema/store-config';
import { ASC_EDITABLE_STATES, resolveAppId } from './release';

/**
 * `space-elevator push` — the inverse of `pull`: deploy the listing copy in
 * `stores/{ios,android}/metadata.json` to both stores, making the repo the source of truth
 * rather than a read-only baseline.
 *
 * This is the first op that can overwrite live store copy, so it is built in two
 * halves: `planApple` / `planPlay` compute a field-level diff and write nothing,
 * and `applyApple` / `applyPlay` take that plan and send it. The CLI shows the
 * plan and requires a confirmation before ever calling apply.
 *
 * What it deliberately does NOT write:
 *   - Screenshots — see the P3 uploader.
 *   - Play release notes / Apple what's-new for a *release*: `space-elevator release`
 *     owns those, because they belong to a version rather than to the listing.
 *     Apple's what's-new lives on the same resource as the description, so it is
 *     pushed here too when present; Play's does not, and is skipped.
 *   - App Privacy: the API has no way to set it, so it stays a console step.
 *
 * Price, availability, age rating and content rights are app-level settings,
 * not listing copy, but they're diffed and written here too, so `ship` sets
 * them with the rest.
 */

/** One field's live→local difference. `from`/`to` are undefined when unset. */
export interface FieldChange {
  readonly path: string;
  readonly from?: string;
  readonly to?: string;
}

const changed = (path: string, from: string | undefined, to: string | undefined): FieldChange[] =>
  // An absent local value means "not managed here", not "clear it" — pushing a
  // delete would silently wipe copy someone wrote in the console.
  to === undefined || (from ?? '') === to ? [] : [{ path, ...(from ? { from } : {}), to }];

// ---------------------------------------------------------------------------
// Apple
// ---------------------------------------------------------------------------

/**
 * The two ASC resources a locale's listing is split across. `version` and
 * `appInfo` hold ONLY the fields that differ from live, so applying a plan
 * writes exactly what the confirmation showed and nothing else. A target with
 * both empty is dropped unless it has a localization to create.
 */
interface AppleLocaleTarget {
  readonly locale: string;
  /** Existing appStoreVersionLocalization id; absent → create it. */
  readonly versionLocalizationId?: string;
  /** Existing appInfoLocalization id; absent → create it. */
  readonly appInfoLocalizationId?: string;
  readonly version: VersionLocalizationAttributes;
  readonly appInfo: AppInfoLocalizationAttributes;
}

export interface ApplePushPlan {
  readonly appId: string;
  /** The editable appInfo — name/subtitle are read-only on the live one. */
  readonly appInfoId: string;
  readonly versionId: string;
  readonly versionString: string;
  readonly changes: ReadonlyArray<FieldChange>;
  readonly targets: ReadonlyArray<AppleLocaleTarget>;
  /** Categories that differ, written onto the editable appInfo. */
  readonly categories: { readonly primaryCategory?: string; readonly secondaryCategory?: string };
  /** The version's copyright, when it differs. */
  readonly copyright?: string;
  /** App Review fields that differ; no id means the version has none yet. */
  readonly review: {
    readonly reviewDetailId?: string;
    readonly attributes: ReviewDetailAttributes;
  };
  /** App-level settings that differ. */
  readonly settings: AppSettingsWrite;
}

/** The app-level settings a push writes; each is present only when it differs. */
export interface AppSettingsWrite {
  readonly contentRights?: string;
  readonly ageRating?: {
    readonly id: string;
    readonly attributes: Readonly<Record<string, string | boolean>>;
  };
  readonly price?: { readonly baseTerritory: string; readonly pricePointId: string };
  readonly availability?:
    | {
        /** The app's availability has never been set: create it, listing every territory. */
        readonly kind: 'create';
        readonly availableInNewTerritories: boolean;
        readonly territories: ReadonlyArray<{
          readonly territory: string;
          readonly available: boolean;
        }>;
      }
    | {
        readonly kind: 'update';
        readonly territories: ReadonlyArray<{ readonly id: string; readonly available: boolean }>;
      };
}

/** The App Review fields `push` manages, all strings but `demoAccountRequired`. */
const REVIEW_TEXT_FIELDS = [
  'contactFirstName',
  'contactLastName',
  'contactPhone',
  'contactEmail',
  'demoAccountName',
  'demoAccountPassword',
  'notes',
] as const;

/**
 * Record a field's difference and, when there is one, stage the value to write.
 * Diffing and building the payload in one pass is what keeps the confirmation
 * honest: whatever the plan printed is exactly what apply sends.
 */
const diffInto = (args: {
  readonly changes: Array<FieldChange>;
  readonly out: Record<string, string>;
  readonly path: string;
  readonly field: string;
  readonly from: string | undefined;
  readonly to: string | undefined;
}): void => {
  const diff = changed(args.path, args.from, args.to);
  if (diff.length === 0) return;
  args.changes.push(...diff);
  if (args.to !== undefined) args.out[args.field] = args.to;
};

/**
 * App Store states in which an appInfo's name/subtitle can still be edited.
 *
 * Deliberately not `ASC_EDITABLE_STATES`, and the difference is not an
 * oversight: that list is about a *version's* metadata and includes
 * `INVALID_BINARY`, which is a build problem and has no appInfo meaning. This
 * one includes `WAITING_FOR_REVIEW`, where the binary is locked but app-level
 * name and subtitle are still editable. Keep them separate.
 */
const APP_INFO_EDITABLE_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'WAITING_FOR_REVIEW',
];

/**
 * Diff local Apple copy against the **editable** App Store version. Not the live
 * one: version-scoped fields (description, keywords, …) are read-only once a
 * version reaches READY_FOR_SALE, so the live listing is the wrong comparison
 * target as well as an impossible write target.
 */
export const planApple = (
  ios: AppleStoreConfig,
): Effect.Effect<ApplePushPlan, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const appId = yield* resolveAppId(ios);

    const versions = yield* asc.getAppStoreVersions(appId);
    const editable = versions.find((v) =>
      ASC_EDITABLE_STATES.includes(v.attributes.appStoreState ?? ''),
    );
    if (!editable) {
      return yield* new StoreConfigError({
        key: appId,
        message:
          'no editable App Store version — every version is live or in review. ' +
          'Run `space-elevator release` to create the next version, then push into it.',
      });
    }

    return yield* planAppleForVersion({
      ios,
      appId,
      versionId: editable.id,
      versionString: editable.attributes.versionString ?? '?',
    });
  });

/** {@link planApple} against one named App Store version rather than the first editable one. */
export const planAppleForVersion = (args: {
  readonly ios: AppleStoreConfig;
  readonly appId: string;
  readonly versionId: string;
  readonly versionString: string;
}): Effect.Effect<ApplePushPlan, StoreError, AscClient> =>
  Effect.gen(function* () {
    const versionLocs = yield* (yield* AscClient).getVersionLocalizations(args.versionId);
    return yield* buildApplePlan({ ...args, versionLocs });
  });

/**
 * What a push will change once a not-yet-created version exists. Apple seeds a
 * new version's localizations from the previous version, all but what's-new,
 * so the seed version minus what's-new is the baseline. Display only: the ids
 * in it belong to the seed, so it is never applied.
 */
export const previewAppleForNewVersion = (args: {
  readonly ios: AppleStoreConfig;
  readonly appId: string;
  readonly versionString: string;
  readonly seedVersionId: string | undefined;
}): Effect.Effect<ApplePushPreview, StoreError, AscClient> =>
  Effect.gen(function* () {
    const seedLocs = args.seedVersionId
      ? yield* (yield* AscClient).getVersionLocalizations(args.seedVersionId)
      : [];
    const plan = yield* buildApplePlan({
      ios: args.ios,
      appId: args.appId,
      versionId: args.seedVersionId ?? '',
      versionString: args.versionString,
      versionLocs: seedLocs.map((l) => ({
        ...l,
        attributes: { ...l.attributes, whatsNew: undefined },
      })),
    });
    return previewOf(plan);
  });

/** The display half of a plan: what changes, and which locales are new to the store. */
export interface ApplePushPreview {
  readonly changes: ReadonlyArray<FieldChange>;
  readonly newLocales: ReadonlyArray<string>;
}

export const previewOf = (plan: ApplePushPlan): ApplePushPreview => ({
  changes: plan.changes,
  newLocales: plan.targets.filter((t) => !t.versionLocalizationId).map((t) => t.locale),
});

const buildApplePlan = (args: {
  readonly ios: AppleStoreConfig;
  readonly appId: string;
  readonly versionId: string;
  readonly versionString: string;
  readonly versionLocs: ReadonlyArray<AscVersionLocalization>;
}): Effect.Effect<ApplePushPlan, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const { ios, appId } = args;

    // An app carries more than one appInfo — the live listing and the editable
    // one — and name/subtitle are read-only on the live one. Taking the first
    // would diff the app-level half against the live listing, the mistake
    // `planApple` avoids for the version half.
    const appInfos = yield* asc.getAppInfos(appId);
    const appInfo =
      appInfos.find((info) => APP_INFO_EDITABLE_STATES.includes(info.appStoreState ?? '')) ??
      appInfos[0];
    if (!appInfo) {
      return yield* new StoreConfigError({
        key: appId,
        message: `app ${appId} has no appInfo to write to`,
      });
    }

    const appInfoLocs = yield* asc.getAppInfoLocalizationsFor(appInfo.id);
    const versionByLocale = new Map(args.versionLocs.map((l) => [l.attributes.locale, l]));
    const infoByLocale = new Map(appInfoLocs.map((l) => [l.attributes.locale, l]));

    const changes: Array<FieldChange> = [];
    const targets: Array<AppleLocaleTarget> = [];

    const liveCategories = yield* asc.getAppInfoCategories(appInfo.id);
    const categories: Record<string, string> = {};
    for (const name of ['primaryCategory', 'secondaryCategory'] as const) {
      diffInto({
        changes,
        out: categories,
        path: `ios.${name}`,
        field: name,
        from: liveCategories[name],
        to: ios[name],
      });
    }

    // A preview of a version that does not exist yet has no id to read from.
    const liveVersion = args.versionId
      ? (yield* asc.getAppStoreVersions(appId)).find((v) => v.id === args.versionId)
      : undefined;
    const versionAttrs: Record<string, string> = {};
    diffInto({
      changes,
      out: versionAttrs,
      path: 'ios.copyright',
      field: 'copyright',
      from: liveVersion?.attributes.copyright ?? undefined,
      to: ios.copyright,
    });

    const liveReview = args.versionId ? yield* asc.getReviewDetail(args.versionId) : undefined;
    const reviewText: Record<string, string> = {};
    for (const name of REVIEW_TEXT_FIELDS) {
      diffInto({
        changes,
        out: reviewText,
        path: `ios.review.${name}`,
        field: name,
        from: liveReview?.attributes[name] ?? undefined,
        to: ios.review?.[name],
      });
    }
    const liveDemo = liveReview?.attributes.demoAccountRequired;
    const localDemo = ios.review?.demoAccountRequired;
    const demoChange = changed(
      'ios.review.demoAccountRequired',
      liveDemo == null ? undefined : String(liveDemo),
      localDemo === undefined ? undefined : String(localDemo),
    );
    changes.push(...demoChange);
    const reviewAttributes: ReviewDetailAttributes = {
      ...reviewText,
      ...(demoChange.length && localDemo !== undefined ? { demoAccountRequired: localDemo } : {}),
    };

    for (const [locale, listing] of Object.entries(ios.locales)) {
      const liveVersion = versionByLocale.get(locale)?.attributes;
      const liveInfo = infoByLocale.get(locale)?.attributes;
      const version: Record<string, string> = {};
      const appInfoAttrs: Record<string, string> = {};

      const field = (
        out: Record<string, string>,
        name: string,
        from: string | undefined,
        to: string | undefined,
      ) => diffInto({ changes, out, path: `ios.${locale}.${name}`, field: name, from, to });

      field(appInfoAttrs, 'name', liveInfo?.name ?? undefined, listing.name);
      field(appInfoAttrs, 'subtitle', liveInfo?.subtitle ?? undefined, listing.subtitle);
      field(
        appInfoAttrs,
        'privacyPolicyUrl',
        liveInfo?.privacyPolicyUrl ?? undefined,
        listing.privacyPolicyUrl,
      );
      field(
        appInfoAttrs,
        'privacyPolicyText',
        liveInfo?.privacyPolicyText ?? undefined,
        listing.privacyPolicyText,
      );
      field(version, 'description', liveVersion?.description ?? undefined, listing.description);
      field(version, 'keywords', liveVersion?.keywords ?? undefined, listing.keywords);
      field(
        version,
        'promotionalText',
        liveVersion?.promotionalText ?? undefined,
        listing.promotionalText,
      );
      field(version, 'whatsNew', liveVersion?.whatsNew ?? undefined, listing.whatsNew);
      field(version, 'marketingUrl', liveVersion?.marketingUrl ?? undefined, listing.marketingUrl);
      field(version, 'supportUrl', liveVersion?.supportUrl ?? undefined, listing.supportUrl);

      const versionLocalizationId = versionByLocale.get(locale)?.id;
      const appInfoLocalizationId = infoByLocale.get(locale)?.id;
      const nothingToDo =
        Object.keys(version).length === 0 &&
        Object.keys(appInfoAttrs).length === 0 &&
        versionLocalizationId !== undefined &&
        appInfoLocalizationId !== undefined;
      if (nothingToDo) continue;

      targets.push({
        locale,
        ...(versionLocalizationId ? { versionLocalizationId } : {}),
        ...(appInfoLocalizationId ? { appInfoLocalizationId } : {}),
        version,
        appInfo: appInfoAttrs,
      });
    }

    const settings = yield* planAppSettings({ ios, appId, appInfoId: appInfo.id, changes });

    return {
      appId,
      appInfoId: appInfo.id,
      versionId: args.versionId,
      versionString: args.versionString,
      changes,
      targets,
      categories,
      ...(versionAttrs.copyright !== undefined ? { copyright: versionAttrs.copyright } : {}),
      review: {
        ...(liveReview ? { reviewDetailId: liveReview.id } : {}),
        attributes: reviewAttributes,
      },
      settings,
    };
  });

/** Apple returns the questionnaire's answers as strings and booleans; anything else reads as unset. */
const answerText = (value: unknown): string | undefined =>
  typeof value === 'string' || typeof value === 'boolean' ? String(value) : undefined;

const priceText = (price: { readonly baseTerritory?: string; readonly customerPrice?: string }) =>
  `${price.customerPrice ?? '?'} in ${price.baseTerritory ?? '?'}`;

/** Territory codes in a change line; past ten, just the count. */
const territoryList = (codes: ReadonlyArray<string>) =>
  codes.length > 10 ? `${codes.length} territories` : codes.join(', ');

/**
 * Diff the app-level settings: content rights, age rating, price and
 * availability. A setting absent from the config isn't read or written.
 */
const planAppSettings = (args: {
  readonly ios: AppleStoreConfig;
  readonly appId: string;
  readonly appInfoId: string;
  readonly changes: Array<FieldChange>;
}): Effect.Effect<AppSettingsWrite, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const { ios, appId, changes } = args;

    let contentRights: string | undefined;
    if (ios.contentRights) {
      const diff = changed(
        'ios.contentRights',
        yield* asc.getContentRights(appId),
        ios.contentRights,
      );
      changes.push(...diff);
      if (diff.length) contentRights = ios.contentRights;
    }

    let ageRating: AppSettingsWrite['ageRating'];
    if (ios.ageRating) {
      const live = yield* asc.getAgeRating(args.appInfoId);
      const attributes: Record<string, string | boolean> = {};
      for (const [field, value] of Object.entries(ios.ageRating)) {
        if (value === undefined) continue;
        const diff = changed(
          `ios.ageRating.${field}`,
          answerText(live.attributes[field]),
          String(value),
        );
        changes.push(...diff);
        if (diff.length) attributes[field] = value;
      }
      if (Object.keys(attributes).length) ageRating = { id: live.id, attributes };
    }

    const price = ios.price ? yield* planPrice({ appId, price: ios.price, changes }) : undefined;
    const availability = ios.availability
      ? yield* planAvailability({ appId, availability: ios.availability, changes })
      : undefined;

    return {
      ...(contentRights ? { contentRights } : {}),
      ...(ageRating ? { ageRating } : {}),
      ...(price ? { price } : {}),
      ...(availability ? { availability } : {}),
    };
  });

const planPrice = (args: {
  readonly appId: string;
  readonly price: ApplePrice;
  readonly changes: Array<FieldChange>;
}): Effect.Effect<AppSettingsWrite['price'], StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const { baseTerritory, customerPrice } = args.price;
    const live = yield* asc.getPrice(args.appId);
    const diff = changed(
      'ios.price',
      live ? priceText(live) : undefined,
      priceText({ baseTerritory, customerPrice }),
    );
    if (!diff.length) return undefined;
    const pricePointId = yield* asc.findPricePoint({
      appId: args.appId,
      territory: baseTerritory,
      customerPrice,
    });
    if (!pricePointId) {
      return yield* new StoreConfigError({
        key: 'ios.price',
        message: `App Store Connect has no ${baseTerritory} price point at ${customerPrice}`,
      });
    }
    args.changes.push(...diff);
    return { baseTerritory, pricePointId };
  });

const planAvailability = (args: {
  readonly appId: string;
  readonly availability: AppleAvailability;
  readonly changes: Array<FieldChange>;
}): Effect.Effect<AppSettingsWrite['availability'], StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const { territories, availableInNewTerritories } = args.availability;
    const live = yield* asc.getAvailability(args.appId);
    const all = territories === 'all' || !live ? yield* asc.listTerritories : [];
    const wanted = new Set(territories === 'all' ? all : territories);

    if (!live) {
      args.changes.push({
        path: 'ios.availability',
        to: `${territories === 'all' ? 'all' : territoryList([...wanted])} territories, new territories ${availableInNewTerritories ? 'on' : 'off'}`,
      });
      return {
        kind: 'create',
        availableInNewTerritories,
        territories: all.map((territory) => ({ territory, available: wanted.has(territory) })),
      };
    }

    if (live.availableInNewTerritories !== availableInNewTerritories) {
      // The API sets this only when availability is first created.
      return yield* new StoreConfigError({
        key: 'ios.availability.availableInNewTerritories',
        message: `live is ${live.availableInNewTerritories}; change it in App Store Connect (Pricing and Availability)`,
      });
    }
    // A territory the read didn't return can't be compared or written, so it
    // mustn't pass as a match.
    const listed = new Set(live.territories.map((t) => t.territory));
    const unlisted = [...wanted].filter((t) => !listed.has(t));
    if (unlisted.length) {
      return yield* new StoreConfigError({
        key: 'ios.availability',
        message: `App Store Connect's availability doesn't list ${territoryList(unlisted)}`,
      });
    }
    const flips = live.territories.filter((t) => wanted.has(t.territory) !== t.available);
    if (!flips.length) return undefined;
    const on = flips.filter((t) => !t.available).map((t) => t.territory);
    const off = flips.filter((t) => t.available).map((t) => t.territory);
    if (on.length) args.changes.push({ path: 'ios.availability.on', to: territoryList(on) });
    if (off.length) args.changes.push({ path: 'ios.availability.off', to: territoryList(off) });
    return {
      kind: 'update',
      territories: flips.map((t) => ({ id: t.id, available: !t.available })),
    };
  });

/** One localization this run brought into existence, with the id Apple assigned. */
export interface CreatedLocalization {
  readonly resource: 'appInfo' | 'version';
  readonly locale: string;
  readonly id: string;
}

export interface ApplePushResult {
  readonly versionString: string;
  readonly locales: ReadonlyArray<string>;
  readonly created: ReadonlyArray<CreatedLocalization>;
  /** Non-localized fields written: 'categories', 'copyright', 'review', and the app settings. */
  readonly fields: ReadonlyArray<string>;
}

export const applyApple = (
  plan: ApplePushPlan,
): Effect.Effect<ApplePushResult, StoreError, AscClient> =>
  Effect.gen(function* () {
    const asc = yield* AscClient;
    const locales: Array<string> = [];
    const created: Array<CreatedLocalization> = [];

    for (const target of plan.targets) {
      // An empty attribute set means that half had no changes — skip the write
      // rather than sending a PATCH that says nothing.
      if (target.appInfoLocalizationId) {
        if (Object.keys(target.appInfo).length > 0) {
          yield* asc.updateAppInfoLocalization({
            localizationId: target.appInfoLocalizationId,
            attributes: target.appInfo,
          });
        }
      } else {
        const id = yield* asc.createAppInfoLocalization({
          appInfoId: plan.appInfoId,
          locale: target.locale,
          attributes: target.appInfo,
        });
        created.push({ resource: 'appInfo', locale: target.locale, id });
      }

      // Creating an appInfo localization makes Apple add the same locale to the
      // editable version, so a locale the plan saw as missing may exist by now.
      const versionLocalizationId =
        target.versionLocalizationId ??
        (yield* asc.getVersionLocalizations(plan.versionId)).find(
          (l) => l.attributes.locale === target.locale,
        )?.id;

      if (versionLocalizationId) {
        if (Object.keys(target.version).length > 0) {
          yield* asc.updateVersionLocalization({
            localizationId: versionLocalizationId,
            attributes: target.version,
          });
        }
      } else {
        const id = yield* asc.createVersionLocalization({
          appStoreVersionId: plan.versionId,
          locale: target.locale,
          attributes: target.version,
        });
        created.push({ resource: 'version', locale: target.locale, id });
      }

      locales.push(target.locale);
    }

    const fields: Array<string> = [];
    if (Object.keys(plan.categories).length > 0) {
      yield* asc.setAppInfoCategories({ appInfoId: plan.appInfoId, ...plan.categories });
      fields.push('categories');
    }
    if (plan.copyright !== undefined) {
      yield* asc.updateAppStoreVersion({
        appStoreVersionId: plan.versionId,
        attributes: { copyright: plan.copyright },
      });
      fields.push('copyright');
    }
    if (Object.keys(plan.review.attributes).length > 0) {
      if (plan.review.reviewDetailId) {
        yield* asc.updateReviewDetail({
          reviewDetailId: plan.review.reviewDetailId,
          attributes: plan.review.attributes,
        });
      } else {
        yield* asc.createReviewDetail({
          appStoreVersionId: plan.versionId,
          attributes: plan.review.attributes,
        });
      }
      fields.push('review');
    }

    const { settings } = plan;
    if (settings.contentRights) {
      yield* asc.setContentRights({ appId: plan.appId, contentRights: settings.contentRights });
      fields.push('contentRights');
    }
    if (settings.ageRating) {
      yield* asc.updateAgeRating({
        ageRatingId: settings.ageRating.id,
        attributes: settings.ageRating.attributes,
      });
      fields.push('ageRating');
    }
    if (settings.price) {
      yield* asc.setPrice({ appId: plan.appId, ...settings.price });
      fields.push('price');
    }
    const availability = settings.availability;
    if (availability?.kind === 'create') {
      yield* asc.createAvailability({
        appId: plan.appId,
        availableInNewTerritories: availability.availableInNewTerritories,
        territories: availability.territories,
      });
      fields.push('availability');
    } else if (availability?.kind === 'update') {
      for (const t of availability.territories) {
        yield* asc.setTerritoryAvailable({ territoryAvailabilityId: t.id, available: t.available });
      }
      fields.push('availability');
    }

    return { versionString: plan.versionString, locales, created, fields };
  });

// ---------------------------------------------------------------------------
// Google Play
// ---------------------------------------------------------------------------

export interface PlayPushPlan {
  readonly packageName: string;
  readonly changes: ReadonlyArray<FieldChange>;
  readonly listings: ReadonlyArray<PlayListingWrite>;
  readonly details?: PlayDetails;
}

const detailKeys = ['defaultLanguage', 'contactEmail', 'contactWebsite', 'contactPhone'] as const;

export const planPlay = (
  android: PlayStoreConfig,
): Effect.Effect<PlayPushPlan, StoreError, PlayClient> =>
  Effect.gen(function* () {
    const play = yield* PlayClient;
    const [liveListings, liveDetails] = yield* Effect.all([
      play.getListings(android.packageName),
      play.getDetails(android.packageName),
    ]);
    const liveByLanguage = new Map(liveListings.map((l) => [l.language, l]));

    const changes: Array<FieldChange> = [];
    const listings: Array<PlayListingWrite> = [];

    for (const [language, listing] of Object.entries(android.locales)) {
      const live = liveByLanguage.get(language);
      const localChanges = [
        ...changed(`android.${language}.title`, live?.title ?? undefined, listing.title),
        ...changed(
          `android.${language}.shortDescription`,
          live?.shortDescription ?? undefined,
          listing.shortDescription,
        ),
        ...changed(
          `android.${language}.fullDescription`,
          live?.fullDescription ?? undefined,
          listing.fullDescription,
        ),
        ...changed(`android.${language}.video`, live?.video ?? undefined, listing.video),
      ];
      if (localChanges.length === 0) continue;

      changes.push(...localChanges);
      // Play's listing endpoint is a PUT, so a changed language is written whole
      // — there is no field-level patch to make. Languages with no changes are
      // skipped entirely instead.
      listings.push({
        language,
        title: listing.title,
        shortDescription: listing.shortDescription,
        fullDescription: listing.fullDescription,
        ...(listing.video !== undefined ? { video: listing.video } : {}),
      });
      // whatsNew is deliberately absent: it is a track release note, written by
      // `space-elevator release`, not part of the listing resource.
    }

    const details: Record<string, string> = {};
    for (const key of detailKeys) {
      diffInto({
        changes,
        out: details,
        path: `android.${key}`,
        field: key,
        from: liveDetails[key] ?? undefined,
        to: android[key],
      });
    }

    return {
      packageName: android.packageName,
      changes,
      listings,
      ...(Object.keys(details).length > 0 ? { details } : {}),
    };
  });

export const applyPlay = (
  plan: PlayPushPlan,
): Effect.Effect<PlayPushResult, StoreError, PlayClient> =>
  Effect.gen(function* () {
    const play = yield* PlayClient;
    // Opening an edit and committing it with nothing in it is a no-op that still
    // shows up as a change in the Play console's history.
    if (plan.listings.length === 0 && !plan.details) {
      return { languages: [], detailsWritten: false, committed: false } satisfies PlayPushResult;
    }
    return yield* play.updateListings({
      packageName: plan.packageName,
      listings: plan.listings,
      ...(plan.details ? { details: plan.details } : {}),
    });
  });
