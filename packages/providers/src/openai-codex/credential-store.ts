import { Clock, Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import type { AbsolutePath } from "@mitome/core/internal";
import { FetchHttpClient, HttpClient } from "effect/http";
import { modifyCredential, readCredential } from "../shared/credential-store.js";
import type { CredentialStoreError } from "../shared/credential-store.js";
import {
  exchangeToken,
  isExpired,
  isTemporaryTokenFailure,
  isTokenRedirect,
  OAuthTokenError,
} from "../shared/oauth.js";
import type { OAuthToken, OAuthTokenFailure } from "../shared/oauth.js";
import { oauth } from "./constants.js";
import type { OAuthCredential } from "./types.js";

export class CredentialUnavailableError extends Schema.TaggedError<
  CredentialUnavailableError,
  { readonly brand: unique symbol }
>()("CredentialUnavailableError", { message: Schema.String }) {}

export type CredentialError = CredentialStoreError | CredentialUnavailableError | OAuthTokenFailure;

const JsonRecord = Schema.Record(Schema.String, Schema.Json);

/** What Mitome reads of `auth.json` as `codex login` writes it; every other field is kept as is. */
const CodexAuth = Schema.Struct({
  tokens: Schema.Struct({
    access_token: Schema.NonEmptyString,
    refresh_token: Schema.NonEmptyString,
    account_id: Schema.String,
  }),
});

const Claims = Schema.fromJsonString(Schema.Struct({ exp: Schema.optional(Schema.Finite) }));

/**
 * When an access token expires, from its `exp` claim. One without a readable claim is used until
 * the Provider rejects it, and then refreshed.
 */
const expiry = (access: string): number => {
  const payload = Buffer.from(access.split(".")[1] ?? "", "base64url").toString("utf8");
  return Option.match(Schema.decodeUnknownOption(Claims)(payload), {
    onNone: () => Number.POSITIVE_INFINITY,
    onSome: ({ exp }) => (exp === undefined ? Number.POSITIVE_INFINITY : exp * 1_000),
  });
};

const credentialFrom = (
  value: Schema.Json | undefined,
): Effect.Effect<OAuthCredential, CredentialUnavailableError> =>
  Schema.decodeUnknownEffect(CodexAuth)(value).pipe(
    Effect.map(({ tokens }) => ({
      type: "oauth" as const,
      access: tokens.access_token,
      refresh: tokens.refresh_token,
      expires: expiry(tokens.access_token),
      accountId: tokens.account_id,
    })),
    Effect.mapError(
      () =>
        new CredentialUnavailableError({
          message: "Not signed in to ChatGPT.",
        }),
    ),
  );

/**
 * `stored` with the tokens `answer` brought, as Codex applies a refresh, keeping every other field:
 * the account id stays the one `codex login` stored.
 */
const rotated = (stored: Schema.Json | undefined, answer: OAuthToken, now: number): Schema.Json => {
  const empty: Readonly<Record<string, Schema.Json>> = {};
  const file = Option.getOrElse(Schema.decodeUnknownOption(JsonRecord)(stored), () => empty);
  const tokens = Option.getOrElse(
    Schema.decodeUnknownOption(JsonRecord)(file["tokens"]),
    () => empty,
  );
  return {
    ...file,
    tokens: {
      ...tokens,
      ...(answer.access === undefined ? undefined : { access_token: answer.access }),
      ...(answer.refresh === undefined ? undefined : { refresh_token: answer.refresh }),
      ...(answer.id === undefined ? undefined : { id_token: answer.id }),
    },
    last_refresh: new Date(now).toISOString(),
  };
};

export class CredentialStore extends Context.Service<
  CredentialStore,
  {
    /** The stored Credential as-is; fails before login. */
    readonly loadCredential: Effect.Effect<
      OAuthCredential,
      CredentialStoreError | CredentialUnavailableError
    >;
    /** A usable Credential; `rejected` is the one the Provider just answered 401 to. */
    readonly credential: (
      rejected?: OAuthCredential,
    ) => Effect.Effect<OAuthCredential, CredentialError>;
  }
>()("@mitome/providers/openai-codex/CredentialStore") {}

export const loadCredential = (
  file: AbsolutePath,
): Effect.Effect<
  OAuthCredential,
  CredentialStoreError | CredentialUnavailableError,
  FileSystem.FileSystem
> => Effect.flatMap(readCredential(file), credentialFrom);

/** A stored Credential is usable while it is not expiring and, after the Provider
 * rejected one, once another process has already rotated it. */
const usable = (
  current: OAuthCredential,
  rejected: OAuthCredential | undefined,
): Effect.Effect<boolean> =>
  Effect.map(
    isExpired(current),
    (expired) => !expired && (rejected === undefined || current.access !== rejected.access),
  );

/** Reads the Credential optimistically and, only when it is unusable, exchanges the
 * refresh token under the storage lock, rechecking first so a Credential already
 * rotated by another process is reused instead of burning its refresh token. */
const credential = Effect.fnUntraced(function* (
  file: AbsolutePath,
  tokenUrl: string,
  rejected: OAuthCredential | undefined,
): Effect.fn.Return<
  OAuthCredential,
  CredentialError,
  HttpClient.HttpClient | FileSystem.FileSystem | Path.Path
> {
  const stored = yield* loadCredential(file);
  if (yield* usable(stored, rejected)) {
    return stored;
  }
  return yield* modifyCredential(file, (locked) =>
    Effect.gen(function* () {
      // Interruptible until the exchange is sent: the endpoint may rotate the token from then on.
      const current = yield* Effect.interruptible(credentialFrom(locked));
      if (yield* Effect.interruptible(usable(current, rejected))) {
        return [locked, current];
      }
      const answer = yield* exchangeToken(tokenUrl, {
        grant_type: "refresh_token",
        refresh_token: current.refresh,
        client_id: oauth.clientId,
      }).pipe(
        Effect.catchTag("OAuthTokenError", (error) =>
          Effect.fail(
            new OAuthTokenError({
              message: isTokenRedirect(error.status)
                ? `Codex sign-in could not be refreshed: the token endpoint redirected instead of answering. ${error.message}`
                : isTemporaryTokenFailure(error)
                  ? `Codex sign-in could not be refreshed right now; try again later. ${error.message}`
                  : `ChatGPT sign-in expired or was revoked. ${error.message}`,
              status: error.status,
              cause: error,
            }),
          ),
        ),
      );
      const access = answer.access ?? current.access;
      const next: OAuthCredential = {
        ...current,
        access,
        refresh: answer.refresh ?? current.refresh,
        expires: expiry(access),
      };
      return [rotated(locked, answer, yield* Clock.currentTimeMillis), next];
    }),
  );
});

export const fsCredentialStoreLayer = (
  file: AbsolutePath,
  tokenUrl: string,
): Layer.Layer<CredentialStore, never, HttpClient.HttpClient | FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    CredentialStore,
    Effect.gen(function* () {
      const httpClient = yield* HttpClient.HttpClient;
      // Only these two: the rest of this context must not replace what a request brings.
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const onPlatform = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        );
      // The exchange's own RequestInit would hide the one the client was built with.
      const builtInit = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
      return {
        loadCredential: onPlatform(loadCredential(file)),
        credential: (rejected) =>
          onPlatform(credential(file, tokenUrl, rejected)).pipe(
            Effect.provideService(HttpClient.HttpClient, httpClient),
            Effect.provideServiceEffect(
              FetchHttpClient.RequestInit,
              Effect.map(Effect.serviceOption(FetchHttpClient.RequestInit), (current) => ({
                ...Option.getOrUndefined(builtInit),
                ...Option.getOrUndefined(current),
              })),
            ),
          ),
      };
    }),
  );
