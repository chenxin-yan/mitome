import { Clock, Effect, Option, Schema } from "effect";
import type { Cause } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientError } from "effect/http";

/** The tokens a token endpoint answered with; each one it left out keeps its stored value. */
export interface OAuthToken {
  readonly access?: string;
  readonly refresh?: string;
  readonly id?: string;
}

export class OAuthTokenError extends Schema.TaggedError<
  OAuthTokenError,
  { readonly brand: unique symbol }
>()("OAuthTokenError", {
  message: Schema.String,
  /** The token endpoint's HTTP status, when it answered with one. */
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

/** The token endpoint said "try later" (429 or 5xx), not that the grant is invalid. */
export const isTemporaryTokenFailure = (error: OAuthTokenError): boolean =>
  error.status !== undefined && (error.status === 429 || error.status >= 500);

/** The token endpoint redirected: that is no answer from it, so it judged no grant. */
export const isTokenRedirect = (status: number | undefined): boolean =>
  status !== undefined && status >= 300 && status < 400;

/** The bound on a token exchange made while a storage lock is held. */
export const tokenExchangeTimeout = "15 seconds";

export type OAuthTokenFailure =
  | Cause.TimeoutError
  | OAuthTokenError
  | HttpClientError.HttpClientError;

/** Every field is optional, as Codex reads it: an answer rotates only what it brings. */
const OAuthTokenResponse = Schema.Struct({
  access_token: Schema.optional(Schema.NonEmptyString),
  refresh_token: Schema.optional(Schema.NonEmptyString),
  id_token: Schema.optional(Schema.NonEmptyString),
});

/** RFC 6749's token error codes: any other value could echo back what was sent. */
const OAuthErrorCode = Schema.Literals([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
]);

/** A token endpoint's error body, of which only a listed error code is ever shown. */
export const OAuthErrorResponse = Schema.Struct({ error: Schema.optional(OAuthErrorCode) });

export const exchangeToken = Effect.fnUntraced(
  function* (
    tokenUrl: string,
    form: Record<string, string>,
  ): Effect.fn.Return<OAuthToken, OAuthTokenFailure, HttpClient.HttpClient> {
    const request = HttpClientRequest.post(tokenUrl).pipe(HttpClientRequest.bodyUrlParams(form));
    const requestInit = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
    const response = yield* HttpClient.execute(request).pipe(
      // A redirect is a failed exchange: following it would resend the form's secrets elsewhere.
      Effect.provideService(FetchHttpClient.RequestInit, {
        ...Option.getOrUndefined(requestInit),
        redirect: "manual",
      }),
    );
    // Not an answer from the token endpoint, so its body is not read as one.
    if (isTokenRedirect(response.status)) {
      return yield* new OAuthTokenError({
        message: `OAuth token exchange failed (HTTP ${response.status}).`,
        status: response.status,
      });
    }
    if (response.status < 200 || response.status >= 300) {
      const { error: code } = yield* response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(OAuthErrorResponse)),
        Effect.orElseSucceed(() => ({ error: undefined })),
      );
      return yield* new OAuthTokenError({
        message: `OAuth token exchange failed (HTTP ${response.status}${code === undefined ? "" : `; ${code}`}).`,
        status: response.status,
      });
    }
    const body = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(OAuthTokenResponse)),
      Effect.mapError(
        () =>
          new OAuthTokenError({ message: "OAuth token exchange returned an invalid response." }),
      ),
    );
    return {
      ...(body.access_token === undefined ? undefined : { access: body.access_token }),
      ...(body.refresh_token === undefined ? undefined : { refresh: body.refresh_token }),
      ...(body.id_token === undefined ? undefined : { id: body.id_token }),
    };
  },
  // Keep refresh bounded while holding the storage lock, including a stalled response body.
  Effect.timeout(tokenExchangeTimeout),
);

// Refresh slightly early so a token expiring mid-flight doesn't cost a 401 round trip.
export const isExpired = (credential: { readonly expires: number }): Effect.Effect<boolean> =>
  Effect.map(Clock.currentTimeMillis, (now) => now >= credential.expires - 60_000);
