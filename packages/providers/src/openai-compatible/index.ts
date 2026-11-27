/**
 * Provider for a separately identified OpenAI-compatible endpoint.
 *
 * @module @mitome/providers/openai-compatible
 */

import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";
import { Layer } from "effect";
import { Provider } from "@mitome/core";
import { apiKeyClientLayer, apiKeyStatus, apiKeyMethods } from "../shared/api-key-client.js";
import type { ApiKey } from "../shared/api-key-client.js";

export { MissingCredentialError } from "../shared/api-key-client.js";

export interface OpenAiCompatibleOptions<Id extends string = string> {
  /** Stable Provider id used in Qualified Model ids. */
  readonly id: Id;
  /** OpenAI-compatible Chat Completions API root. */
  readonly baseUrl: string;
  /**
   * The endpoint's API key, if it takes one (compatible endpoints name none by default): by its
   * name, `env`, read from the environment first, then from the file of that name in the state
   * directory's `secrets`; or the key itself, `value`, handed over by the program.
   */
  readonly apiKey?: ApiKey;
  /**
   * Context windows by endpoint-native Model id, such as `{ "llama-3.1-8b": { contextWindow: 128000 } }`.
   * Compatible endpoints share no catalog, so ids without an entry have no known window.
   */
  readonly models?: Provider.ModelMetadataMap;
}

export const openaiCompatible = <const Id extends string>(
  options: OpenAiCompatibleOptions<Id> & {
    readonly id: Provider.ValidProviderId<Id>;
  },
) => {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const { apiKey } = options;
  return Provider.make(options.id, {
    // Compatible endpoints share no catalog: every endpoint-native Model id is accepted as-is.
    modelIds: [] as const,
    credential: apiKey === undefined ? undefined : apiKeyStatus(apiKey),
    methods: apiKey === undefined ? [] : apiKeyMethods(apiKey),
    provision: (model) =>
      OpenAiLanguageModel.layer({ model }).pipe(
        Layer.provide(apiKeyClientLayer(apiKey, baseUrl, OpenAiClient.layer)),
      ),
    models: options.models,
  });
};
