import {
  Config,
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import type { Path, Redacted } from "effect";
import { Interaction, SignInError } from "@mitome/core";
import type { Provider } from "@mitome/core";
import { joinPath, stateDirectory, stateDirectoryMessage } from "@mitome/core/internal";
import { FetchHttpClient, HttpClient } from "effect/http";
import { ensureDirectory, writePrivateFile } from "./credential-store.js";
import { rejectingModelRedirects } from "./model-http-client.js";
import { platformLayer } from "./platform.js";

/**
 * The Provider has no credential to send when its Model is provisioned: no API key is set or
 * stored, and it has no sign-in to read instead. The message says what to do.
 */
export class MissingCredentialError extends Schema.TaggedError<
  MissingCredentialError,
  { readonly brand: unique symbol }
>()("MissingCredentialError", { message: Schema.String }) {}

/**
 * An API key: by its name, `env`, looked up in the environment and then among the stored keys, or
 * the key itself, `value`, which the program hands over, such as one it read from its own store.
 */
export type ApiKeyOption =
  | { readonly env?: string; readonly value?: never }
  | { readonly value: Redacted.Redacted<string>; readonly env?: never };

/** An API key as a Provider uses it: by name, or given. */
export type ApiKey =
  | { readonly env: string; readonly value?: never }
  | { readonly value: Redacted.Redacted<string>; readonly env?: never };

/** The API key an option names, `env` by default. */
export const apiKeyOf = (option: ApiKeyOption | undefined, env: string): ApiKey =>
  option?.value === undefined ? { env: option?.env ?? env } : { value: option.value };

/** Where API keys are stored: one file per key, named as its variable, in the state directory. */
const secrets = Effect.suspend(() => {
  const state = stateDirectory();
  return state === undefined
    ? Effect.fail(
        new MissingCredentialError({ message: `No state directory. ${stateDirectoryMessage}` }),
      )
    : Effect.succeed(joinPath(state, "secrets"));
});

/** A key's value from `provider`, if it has one; a source that cannot be read stays a `ConfigError`. */
const lookUp = (name: string, provider: ConfigProvider.ConfigProvider) =>
  Effect.provideService(
    Effect.gen(function* () {
      return yield* Config.option(Config.Redacted(name));
    }),
    ConfigProvider.ConfigProvider,
    provider,
  );

// The ambient provider, which is the environment unless a program says otherwise, then the
// environment read afresh, so a key set after startup is seen.
const environment = Effect.map(
  Effect.service(ConfigProvider.ConfigProvider),
  (ambient): ConfigProvider.ConfigProvider =>
    ConfigProvider.orElse(ambient, ConfigProvider.fromEnv()),
);
const stored = Effect.flatMap(secrets, (rootPath) => ConfigProvider.fromDir({ rootPath }));

/**
 * Reads the API key named `name`: from the environment first, so a one-off override wins, else
 * from the file of that name in the state directory's `secrets`.
 */
export const readApiKey = (
  key: ApiKey,
): Effect.Effect<Redacted.Redacted, MissingCredentialError | Config.ConfigError> =>
  key.value === undefined ? readNamed(key.env) : Effect.succeed(key.value);

const readNamed = (
  name: string,
): Effect.Effect<Redacted.Redacted, MissingCredentialError | Config.ConfigError> =>
  Effect.gen(function* () {
    const found = yield* lookUp(
      name,
      ConfigProvider.orElse(
        yield* environment,
        // Without a state directory nothing is stored.
        yield* Effect.orElseSucceed(stored, () => ConfigProvider.fromEnv({ env: {} })),
      ),
    );
    return yield* Option.match(found, {
      onNone: () => Effect.fail(new MissingCredentialError({ message: `${name} is not set.` })),
      onSome: Effect.succeed,
    });
  }).pipe(Effect.provide(platformLayer));

/** Whether the API key is given, set or stored, and where. */
export const apiKeyStatus = (key: ApiKey): Effect.Effect<Provider.CredentialStatus> =>
  key.value === undefined
    ? namedStatus(key.env)
    : Effect.succeed({ ready: true, method: "apiKey", source: "given by the program" });

const namedStatus = (name: string): Effect.Effect<Provider.CredentialStatus> =>
  Effect.gen(function* (): Effect.fn.Return<
    Provider.CredentialStatus,
    Config.ConfigError | MissingCredentialError,
    FileSystem.FileSystem | Path.Path
  > {
    if (Option.isSome(yield* lookUp(name, yield* environment))) {
      return { ready: true, method: "apiKey", source: `${name} (environment)` };
    }
    const directory = yield* Effect.option(secrets);
    if (Option.isSome(directory) && Option.isSome(yield* lookUp(name, yield* stored))) {
      const where = joinPath(directory.value, name);
      return { ready: true, method: "apiKey", source: `${name} (stored)`, where };
    }
    return { ready: false };
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({ ready: false, problem: error.message.replaceAll(/\s+/g, " ") }),
    ),
    Effect.provide(platformLayer),
  );

/** The methods to sign in with the API key: by name, asking for it and storing it; given, none. */
export const apiKeyMethods = (key: ApiKey): ReadonlyArray<Provider.SignInMethod> =>
  key.value === undefined ? [apiKeySignIn(key.env)] : [];

/** Signing in with an API key: it asks for the key, without showing it, and stores it. */
const apiKeySignIn = (name: string): Provider.SignInMethod => ({
  name: "apiKey",
  label: "API key",
  signIn: Effect.gen(function* () {
    const { show, ask } = yield* Interaction;
    const answer = yield* ask(`${name}:`, { hidden: true });
    if (answer === undefined || answer.trim() === "") {
      return yield* new MissingCredentialError({
        message: `No ${name} given; nothing stored.`,
      });
    }
    const directory = yield* secrets;
    const file = joinPath(directory, name);
    yield* ensureDirectory(file);
    yield* writePrivateFile(
      file,
      joinPath(directory, `.${name}-${crypto.randomUUID()}`),
      `${answer.trim()}\n`,
    );
    yield* show(`Stored ${name}.`);
  }).pipe(
    // The Host's own failure to ask goes back to it unchanged.
    Effect.mapError((error) =>
      Predicate.isTagged(error, "InteractionError")
        ? error
        : new SignInError({ message: error.message, cause: error }),
    ),
    Effect.provide(platformLayer),
  ),
  signOut: Effect.gen(function* () {
    const file = joinPath(yield* secrets, name);
    yield* (yield* FileSystem.FileSystem).remove(file, { force: true });
  }).pipe(
    Effect.mapError(
      (error) =>
        new SignInError({
          message: Predicate.isTagged(error, "MissingCredentialError")
            ? error.message
            : `Could not remove ${name}: ${error.message}`,
          cause: error,
        }),
    ),
    Effect.provide(platformLayer),
  ),
});

/**
 * The fetch HttpClient for Model requests: it never follows a redirect, so a Model request, with
 * its key and the conversation, is never sent on to another host.
 */
export const modelHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.flatMap(HttpClient.HttpClient, rejectingModelRedirects),
).pipe(Layer.provide(FetchHttpClient.layer));

/**
 * Builds a Provider client Layer from its API key, if it takes one, and an API root.
 * The client serves Model requests only, so it never follows a redirect.
 */
export const apiKeyClientLayer = <Id, E>(
  key: ApiKey | undefined,
  baseUrl: string,
  layer: (options: {
    readonly apiKey?: Redacted.Redacted | undefined;
    readonly apiUrl: string;
  }) => Layer.Layer<Id, E, HttpClient.HttpClient>,
): Layer.Layer<Id, E | MissingCredentialError | Config.ConfigError> =>
  Layer.unwrap(
    Effect.map(key === undefined ? Effect.undefined : readApiKey(key), (apiKey) =>
      layer({ apiUrl: baseUrl, apiKey }).pipe(Layer.provide(modelHttpClient)),
    ),
  );
