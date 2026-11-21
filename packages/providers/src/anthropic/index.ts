/**
 * Official Anthropic Provider authenticated with an API-key Credential.
 *
 * @module @mitome/providers/anthropic
 */

import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import { Layer } from "effect";
import { Provider } from "@mitome/core";
import {
  apiKeyClientLayer,
  apiKeyOf,
  type ApiKeyOption,
  apiKeyStatus,
  apiKeyMethods,
} from "../shared/api-key-client.js";
import { defaultApiKeyEnv } from "./defaults.js";
import { knownModelIds } from "./models.js";

export { knownModelIds, type KnownModelId } from "./models.js";
export { MissingCredentialError } from "../shared/api-key-client.js";

/** How the Anthropic Provider authenticates: with an API key. */
export interface AnthropicOptions {
  /**
   * The API key: by its name, `env`, read from the environment first, then from the file of that
   * name in the state directory's `secrets`, where signing in stores it (`ANTHROPIC_API_KEY` by
   * default); or the key itself, `value`, handed over by the program.
   */
  readonly apiKey?: ApiKeyOption;
  /** Anthropic API origin without `/v1`, primarily for controlled endpoints and proxies. */
  readonly baseUrl?: string;
}

/** Creates the Anthropic Provider, authenticated with an API key. */
export const anthropic = (options: AnthropicOptions = {}) => {
  const apiKey = apiKeyOf(options.apiKey, defaultApiKeyEnv);
  // The client's request paths already start with /v1.
  const baseUrl = (options.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
  const client = apiKeyClientLayer(apiKey, baseUrl, AnthropicClient.layer);
  return Provider.make("anthropic", {
    modelIds: knownModelIds,
    credential: apiKeyStatus(apiKey),
    provision: (model) =>
      // Anthropic allows at most 20 strict Tools per request and at most 24 optional parameters
      // across strict schemas (structured outputs documentation, "Explicit limits"), so Tools are
      // not strict by default; a Tool annotated `Tool.Strict` stays strict. Structured outputs stay
      // on so `generateObject` sends a native output format.
      AnthropicLanguageModel.layer({
        model,
        config: { strictJsonSchema: false, cache_control: { type: "ephemeral" } },
      }).pipe(Layer.provide(client)),
    methods: apiKeyMethods(apiKey),
  });
};
