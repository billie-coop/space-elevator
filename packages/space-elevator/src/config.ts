import { Config, Effect, type Redacted } from 'effect';
import { StoreConfigError } from './errors';

/**
 * Secrets are read through Effect's `Config` module: env-driven, CI-friendly,
 * never committed. Private keys are held as `Redacted` so they don't leak into
 * logs or error output. `.p8` / service-account contents are passed in via env
 * (literal PEM with real or `\n`-escaped newlines), not file paths in git.
 */

export interface AppleCredentials {
  /** Issuer ID (team) or — for an App-Manager key — the key's issuer. */
  readonly issuerId: string;
  /** The 10-char Key ID for the App Store Connect API key. */
  readonly keyId: string;
  /** PEM contents of the `.p8` private key (ES256 / P-256). */
  readonly privateKey: Redacted.Redacted<string>;
}

export interface GoogleCredentials {
  /** Service-account email (`...@...iam.gserviceaccount.com`). */
  readonly clientEmail: string;
  /** PEM contents of the service-account RSA private key. */
  readonly privateKey: Redacted.Redacted<string>;
}

const appleConfig = Config.all({
  issuerId: Config.String('APP_STORE_CONNECT_ISSUER_ID'),
  keyId: Config.String('APP_STORE_CONNECT_KEY_ID'),
  privateKey: Config.Redacted('APP_STORE_CONNECT_PRIVATE_KEY'),
});

const googleConfig = Config.all({
  clientEmail: Config.String('GOOGLE_SERVICE_ACCOUNT_CLIENT_EMAIL'),
  privateKey: Config.Redacted('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY'),
});

const mapConfigError = (key: string) => (cause: Config.ConfigError) =>
  new StoreConfigError({
    key,
    message: `missing or invalid configuration for ${key}: ${String(cause)}`,
  });

export const loadAppleCredentials: Effect.Effect<AppleCredentials, StoreConfigError> =
  appleConfig.pipe(Effect.mapError(mapConfigError('APP_STORE_CONNECT_*')));

export const loadGoogleCredentials: Effect.Effect<GoogleCredentials, StoreConfigError> =
  googleConfig.pipe(Effect.mapError(mapConfigError('GOOGLE_SERVICE_ACCOUNT_*')));

/** Normalize a PEM that may have `\n`-escaped newlines (common in env vars). */
export const normalizePem = (pem: string): string => pem.replace(/\\n/g, '\n').trim();
