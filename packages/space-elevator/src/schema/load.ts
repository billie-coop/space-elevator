import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Effect, Schema } from 'effect';
import { StoreConfigError } from '../errors';
import { AppleStoreConfig, PlayStoreConfig, type StoreWorkspace } from './store-config';

const errMsg = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

// ---------------------------------------------------------------------------
// Conventional paths under <app>/stores/
// ---------------------------------------------------------------------------

export const storesRoot = (appDir: string): string => join(appDir, 'stores');
export const appleConfigPath = (appDir: string): string =>
  join(storesRoot(appDir), 'ios', 'metadata.json');
export const playConfigPath = (appDir: string): string =>
  join(storesRoot(appDir), 'android', 'metadata.json');

// ---------------------------------------------------------------------------
// Decode + read
// ---------------------------------------------------------------------------

/** Read a JSON file and decode it against `schema`. */
const readJsonFile = <A, I>(
  path: string,
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, StoreConfigError> =>
  Effect.tryPromise({
    try: () => readFile(path, 'utf8'),
    catch: (cause) =>
      new StoreConfigError({ key: path, message: `could not read ${path}: ${errMsg(cause)}` }),
  }).pipe(
    Effect.flatMap((text) =>
      Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
        Effect.mapError(
          (parseError) =>
            new StoreConfigError({
              key: path,
              message: `${path} failed validation: ${parseError.message}`,
            }),
        ),
      ),
    ),
  );

/** Read + validate one platform file; `undefined` if the file does not exist. */
const readOptional = <A, I>(
  path: string,
  schema: Schema.Codec<A, I>,
): Effect.Effect<A | undefined, StoreConfigError> =>
  readJsonFile(path, schema).pipe(
    Effect.catchIf(
      (e) => e.message.includes('ENOENT') || e.message.includes('no such file'),
      () => Effect.undefined,
    ),
  );

export const loadAppleStoreConfig = (appDir: string) =>
  readJsonFile(appleConfigPath(appDir), AppleStoreConfig);

export const loadPlayStoreConfig = (appDir: string) =>
  readJsonFile(playConfigPath(appDir), PlayStoreConfig);

/** Load the whole `<app>/stores/` workspace; each platform is optional. */
export const loadStoreWorkspace = (
  appDir: string,
): Effect.Effect<StoreWorkspace, StoreConfigError> =>
  Effect.gen(function* () {
    const ios = yield* readOptional(appleConfigPath(appDir), AppleStoreConfig);
    const android = yield* readOptional(playConfigPath(appDir), PlayStoreConfig);
    return { root: storesRoot(appDir), ios, android };
  });

// ---------------------------------------------------------------------------
// Write (pull / push)
// ---------------------------------------------------------------------------

const writeJson = (path: string, value: unknown): Effect.Effect<void, StoreConfigError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => mkdir(dirname(path), { recursive: true }),
      catch: (cause) =>
        new StoreConfigError({
          key: path,
          message: `could not create ${dirname(path)}: ${errMsg(cause)}`,
        }),
    });
    yield* Effect.tryPromise({
      try: () => writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8'),
      catch: (cause) =>
        new StoreConfigError({ key: path, message: `could not write ${path}: ${errMsg(cause)}` }),
    });
  });

export const writeAppleStoreConfig = (appDir: string, config: AppleStoreConfig) =>
  writeJson(appleConfigPath(appDir), config);

export const writePlayStoreConfig = (appDir: string, config: PlayStoreConfig) =>
  writeJson(playConfigPath(appDir), config);
