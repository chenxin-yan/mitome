/**
 * Official Anthropic Provider, authenticated by an API key or the Claude Console sign-in.
 *
 * @module @mitome/providers/anthropic
 */

import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import { Effect, Layer } from "effect";
import type { Config } from "effect";
import type { LanguageModel } from "effect/ai";
import { Provider } from "@mitome/core";
import {
  apiKeyClientLayer,
  apiKeyOf,
  apiKeyStatus,
  apiKeyMethods,
} from "../shared/api-key-client.js";
import type { ApiKeyOption, MissingCredentialError } from "../shared/api-key-client.js";
import { defaultApiKeyEnv, defaultProfile } from "./defaults.js";
import { consoleSignIn } from "./login.js";
import { knownModelIds } from "./models.js";
import type { UnusableProfileError } from "./profile-error.js";
import { defaultBaseUrl, profileClientLayer, profileStatus } from "./profile.js";

export { knownModelIds, type KnownModelId } from "./models.js";
export { MissingCredentialError } from "../shared/api-key-client.js";
export { UnusableProfileError } from "./profile-error.js";

/**
 * How the Anthropic Provider authenticates. Both ways are always on: an API key when one is found,
 * otherwise the Claude Console sign-in.
 */
export interface AnthropicOptions {
  /**
   * The API key: by its name, `env`, read from the environment first, then from the file of that
   * name in the state directory's `secrets`, where signing in stores it (`ANTHROPIC_API_KEY` by
   * default); or the key itself, `value`, handed over by the program.
   */
  readonly apiKey?: ApiKeyOption;
  /** The Claude Console sign-in, read when no API key is found. */
  readonly oauth?: {
    /** The profile `ant auth login --profile=<name>` writes; `mitome` by default. */
    readonly profile?: string;
  };
  /** Anthropic API origin without `/v1`, primarily for controlled endpoints and proxies. */
  readonly baseUrl?: string;
}

/**
 * Creates the Anthropic Provider. An API key wins when one is found; otherwise it reads the
 * Claude Console sign-in of the profile. Both bill the Console organisation at API rates.
 */
export const anthropic = (options: AnthropicOptions = {}) => {
  const apiKey = apiKeyOf(options.apiKey, defaultApiKeyEnv);
  const profile = options.oauth?.profile ?? defaultProfile;
  // The client's request paths already start with /v1.
  const baseUrl = options.baseUrl?.replace(/\/+$/, "") ?? defaultBaseUrl;
  const client = apiKeyClientLayer(apiKey, baseUrl, AnthropicClient.layer).pipe(
    Layer.catchTag("MissingCredentialError", () => profileClientLayer(profile, options.baseUrl)),
  );
  return Provider.make("anthropic", {
    modelIds: knownModelIds,
    credential: Effect.flatMap(apiKeyStatus(apiKey), (key) =>
      key.ready
        ? Effect.succeed(key)
        : Effect.map(profileStatus(profile), (signIn) =>
            // A key that is there but cannot be read says what is wrong, before a missing sign-in.
            signIn.ready || key.problem === undefined ? signIn : key,
          ),
    ),
    provision: (
      model,
    ): Layer.Layer<
      LanguageModel.LanguageModel,
      MissingCredentialError | UnusableProfileError | Config.ConfigError
    > =>
      // Anthropic allows at most 20 strict Tools per request and at most 24 optional parameters
      // across strict schemas (structured outputs documentation, "Explicit limits"), so Tools are
      // not strict by default; a Tool annotated `Tool.Strict` stays strict. Structured outputs stay
      // on so `generateObject` sends a native output format.
      AnthropicLanguageModel.layer({
        model,
        config: { strictJsonSchema: false, cache_control: { type: "ephemeral" } },
      }).pipe(Layer.provide(client)),
    methods: [...apiKeyMethods(apiKey), consoleSignIn(profile)],
  });
};
