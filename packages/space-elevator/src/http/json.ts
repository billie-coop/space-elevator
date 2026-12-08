import { Effect, Schema } from 'effect';
import { StoreApiError, type StoreName } from '../errors';
import type { HttpResponse } from './HttpClient';

/** Fail unless the response is 2xx, then JSON-parse the body. */
export const expectJson = (args: {
  readonly store: StoreName;
  readonly url: string;
  readonly res: HttpResponse;
}): Effect.Effect<unknown, StoreApiError> => {
  const { store, url, res } = args;
  if (res.status < 200 || res.status >= 300) {
    return Effect.fail(new StoreApiError({ store, status: res.status, url, body: res.body }));
  }
  return Effect.try({
    try: () => JSON.parse(res.body) as unknown,
    catch: () => new StoreApiError({ store, status: res.status, url, body: res.body }),
  });
};

/** Decode a 2xx JSON body against a schema, mapping parse failures to StoreApiError. */
export const decodeJson = <A, I>(args: {
  readonly store: StoreName;
  readonly url: string;
  readonly res: HttpResponse;
  readonly schema: Schema.Codec<A, I>;
}): Effect.Effect<A, StoreApiError> => {
  const { store, url, res } = args;
  if (res.status < 200 || res.status >= 300) {
    return Effect.fail(new StoreApiError({ store, status: res.status, url, body: res.body }));
  }
  return Schema.decodeEffect(Schema.fromJsonString(args.schema))(res.body).pipe(
    Effect.mapError(
      (parseError) =>
        new StoreApiError({
          store,
          status: res.status,
          url,
          body: `response did not match expected shape: ${parseError.message}`,
        }),
    ),
  );
};
