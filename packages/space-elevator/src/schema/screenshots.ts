import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Effect } from 'effect';
import { StoreConfigError } from '../errors';
import { DEVICE_FAMILIES, type DeviceFamilyId } from './store-config';

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg'];

const isImage = (file: string): boolean =>
  IMAGE_EXTENSIONS.some((ext) => file.toLowerCase().endsWith(ext));

/**
 * Conventional screenshot directory for a platform:
 *   <platformDir>/screenshots/<locale>/<deviceFamily>/
 * where `platformDir` is `<app>/stores/ios` or `<app>/stores/android`.
 */
export const screenshotDir = (args: {
  readonly platformDir: string;
  readonly locale: string;
  readonly deviceFamily: DeviceFamilyId;
}): string => join(args.platformDir, 'screenshots', args.locale, args.deviceFamily);

/**
 * Ordered absolute image paths in a directory, **sorted by filename** — so a
 * pipeline that emits `01-…`, `02-…` gets correct store ordering for free.
 * A missing directory means "no screenshots" → empty list (not an error).
 */
export const resolveScreenshotFiles = (
  dir: string,
): Effect.Effect<ReadonlyArray<string>, StoreConfigError> =>
  Effect.tryPromise({
    try: () => readdir(dir),
    catch: (cause) => {
      const msg = cause instanceof Error ? cause.message : String(cause);
      return new StoreConfigError({
        key: dir,
        message: `could not read screenshots in ${dir}: ${msg}`,
      });
    },
  }).pipe(
    Effect.map((entries): ReadonlyArray<string> =>
      entries
        .filter(isImage)
        .sort((a, b) => a.localeCompare(b))
        .map((file) => join(dir, file)),
    ),
    Effect.catchIf(
      (e) => e.message.includes('ENOENT') || e.message.includes('no such file'),
      () => Effect.succeed([]),
    ),
  );

/** Portrait pixel sizes a store accepts for a family; empty when size is flexible. */
export const familySizes = (
  deviceFamily: DeviceFamilyId,
): ReadonlyArray<{ readonly width: number; readonly height: number }> =>
  DEVICE_FAMILIES[deviceFamily].sizes;
