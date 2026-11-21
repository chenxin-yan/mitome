import { Effect, Layer } from "effect";
import type { LanguageModel } from "effect/ai";
import type { InteractionError, SignInError } from "./errors.js";
import type { Interaction } from "./interaction.js";

// The key under which a Provider keeps how it provisions a Model. Not exported, so code outside
// this module cannot name that field.
const ProviderTypeId: unique symbol = Symbol("mitome/Provider");

/**
 * A configured model Provider with non-secret catalog hints. `E` and `R` are the error and
 * requirements of provisioning one of its Models.
 */
export interface Provider<
  Id extends string = string,
  ModelIds extends ReadonlyArray<string> = ReadonlyArray<string>,
  E = never,
  R = never,
> {
  /** @internal How it provisions a Model; read through `model`. */
  readonly [ProviderTypeId]: (modelId: string) => Layer.Layer<LanguageModel.LanguageModel, E, R>;
  readonly id: Id;
  /** Catalog hints; any Provider-native Model id may still be selected. */
  readonly modelIds: ModelIds;
  /** What it knows of some Model ids, such as their context windows; hints, as `modelIds` are. */
  readonly models: ModelMetadataMap;
  /**
   * Whether the Provider can authenticate now, by which method and from where. It reads; it never
   * signs in.
   */
  readonly credential: Effect.Effect<CredentialStatus>;
  /** The methods a person signs in by, each always on; none when it needs no credential. */
  readonly methods: ReadonlyArray<SignInMethod>;
}

/**
 * The methods a person signs in to a Provider by: an API key, OAuth, or a device code, which gets
 * the credential the Provider's `oauth` keeps on a machine without a browser.
 */
export const methodNames = ["apiKey", "oauth", "device"] as const;

/** How a person signs in to a Provider. */
export type Method = (typeof methodNames)[number];

/** Whether a Provider's credential is ready, as data a Host formats. */
export type CredentialStatus =
  | {
      readonly ready: true;
      /**
       * The method a ready credential is for. Never `device`: that is another way to get the
       * credential `oauth` keeps, and is reported as `oauth`.
       */
      readonly method?: Exclude<Method, "device">;
      /** Where a ready credential comes from, in a few words, such as `OPENAI_API_KEY (stored)`. */
      readonly source?: string;
      /** The file or profile it is kept in, when it is kept. */
      readonly where?: string;
    }
  | {
      readonly ready: false;
      /** What is wrong with a credential that is there but cannot be used. */
      readonly problem?: string;
    };

/** One method a person signs in to a Provider by, and out again. */
export interface SignInMethod {
  /** Its name, as the Provider's option of the same name, or `device`. */
  readonly name: Method;
  /** What a menu shows for it, such as `API key`. */
  readonly label: string;
  /**
   * Signs in, talking to the person through the Host's `Interaction`, and keeps the credential.
   * Fails with the `InteractionError` of a question the Host could not ask.
   */
  readonly signIn: Effect.Effect<void, SignInError | InteractionError, Interaction>;
  /**
   * Removes what signing in by this method kept; absent when another method of the Provider
   * removes the same credential.
   */
  readonly signOut?: Effect.Effect<void, SignInError>;
}

/**
 * Any configured Provider, whatever its catalog, provisioning error or requirements: what
 * declaration, catalog and authentication code holds. It does not claim the Provider provisions
 * without further requirements; only a Provider's own static type can say that.
 */
export type AnyProvider = Provider<string, ReadonlyArray<string>, unknown, unknown>;

/**
 * Constrains a Provider id literal so it can form a Qualified Model id. Nothing checks a Provider
 * id at runtime, so a plain `string` is refused with `""`: neither is known to have a first
 * character. A union is refused when any member is, so every id it may be is valid. A template
 * such as `custom-${string}` passes: no type can tell what it will hold.
 *
 * Shaped as an intersection rather than a bare conditional so it stays idempotent:
 * `Id & ValidProviderId<Id>` collapses back to `ValidProviderId<Id>`, which is what lets
 * wrapper factories forward an unresolved `Id` into `Provider.make`.
 */
export type ValidProviderId<Id extends string> = Id &
  ([
    Id extends `${string}/${string}` ? true : Id extends `${infer _First}${string}` ? never : true,
  ] extends [never]
    ? unknown
    : never);

/** A Provider-qualified Model id, written as `provider/model`. */
export type QualifiedModelId<Value extends AnyProvider> =
  Value extends Provider<infer Id, infer ModelIds, infer _E, infer _R>
    ? `${Id}/${ModelIds[number] | (string & {})}`
    : never;

/** Non-secret facts a Provider knows about one Provider-native Model id. */
export interface ModelMetadata {
  /** Context window in tokens, as the Provider reports it; a hint, not an entitlement check. */
  readonly contextWindow: number;
}

/** Per-Model metadata keyed by Provider-native Model id; ids without an entry stay unknown. */
export type ModelMetadataMap = Readonly<Record<string, ModelMetadata>>;

const noCredential: Effect.Effect<CredentialStatus> = Effect.succeed({ ready: true });

/**
 * Creates a configured Provider without exposing credentials or provisioning behavior. The
 * Provider's type keeps its provisioning Layer's error and requirements; provisioning stays lazy.
 * Throws a `TypeError` when a Model's `contextWindow` is not a positive whole number.
 */
export const make = <
  const Id extends string,
  const ModelIds extends ReadonlyArray<string>,
  E = never,
  R = never,
>(
  id: ValidProviderId<Id>,
  options: {
    /** Catalog hints; any Provider-native Model id may still be selected. */
    readonly modelIds: ModelIds;
    readonly provision: (modelId: string) => Layer.Layer<LanguageModel.LanguageModel, E, R>;
    readonly models?: ModelMetadataMap | undefined;
    /** Whether the credential is ready, and why; without it, the Provider needs none. */
    readonly credential?: Effect.Effect<CredentialStatus> | undefined;
    /** How a person signs in; without them, there is nothing to sign in to. */
    readonly methods?: ReadonlyArray<SignInMethod> | undefined;
  },
): Provider<Id, ModelIds, E, R> => {
  const { modelIds, credential = noCredential, provision, models = {}, methods = [] } = options;
  if (
    !Object.values(models).every(
      ({ contextWindow }) => Number.isSafeInteger(contextWindow) && contextWindow > 0,
    )
  ) {
    throw new TypeError(
      "Provider models must give each Model id a positive whole-number contextWindow",
    );
  }
  // Suspended, so serialising or inspecting a Provider, which a log may do, never shows a value
  // these Effects captured, such as a key.
  return {
    [ProviderTypeId]: provision,
    id,
    modelIds,
    models,
    credential: Effect.suspend(() => credential),
    methods: methods.map(({ name, label, signIn, signOut }) => ({
      name,
      label,
      signIn: Effect.suspend(() => signIn),
      ...(signOut === undefined ? undefined : { signOut: Effect.suspend(() => signOut) }),
    })),
  };
};

/**
 * The Model binding a Provider provisions for one Provider-native Model id, built only when the
 * Layer is, with the Provider's provisioning error and requirements. Its type exposes only the
 * Model. At runtime it keeps the other services the provisioning Layer builds, because a
 * Provider's own code may read them from the caller's context on each request. This neither parses
 * Qualified Model ids nor applies defaults; selection belongs to the composing application.
 */
export const model = <E, R>(
  provider: Provider<string, ReadonlyArray<string>, E, R>,
  modelId: string,
): Layer.Layer<LanguageModel.LanguageModel, E, R> =>
  Layer.suspend(() => provider[ProviderTypeId](modelId));
