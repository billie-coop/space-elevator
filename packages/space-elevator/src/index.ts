import { Layer } from 'effect';
import { AppleAuthLive } from './auth/AppleAuth';
import { GoogleAuthLive } from './auth/GoogleAuth';
import { AscClientLive } from './clients/AscClient';
import { PlayClientLive } from './clients/PlayClient';
import { HttpClientLive } from './http/HttpClient';

export * from './auth/AppleAuth';
export * from './auth/apple-jwt';
export * from './auth/GoogleAuth';
export * from './auth/google-jwt';
export * from './clients/AscClient';
export * from './clients/PlayClient';
export * from './config';
export * from './errors';
export * from './http/HttpClient';
export * from './http/json';
export * from './ops/play-reports';
export * from './ops/pull';
export * from './ops/release-state';
export * from './ops/review-report';
export * from './ops/reviews';
export * from './ops/screenshots-live';
export * from './ops/submit-review';
export * from './schema/load';
export * from './schema/screenshots';
export * from './schema/store-config';

/**
 * Fully-wired production layer: Node `fetch` transport, both auth providers,
 * both store clients. Secrets are read from the ambient Effect ConfigProvider
 * (i.e. `process.env`) — provide your own ConfigProvider to source them
 * elsewhere. Tests compose their own layers from the `*Test` helpers instead.
 */
export const StoreManagerLive = Layer.merge(AscClientLive, PlayClientLive).pipe(
  Layer.provideMerge(Layer.merge(AppleAuthLive, GoogleAuthLive)),
  Layer.provideMerge(HttpClientLive),
);
