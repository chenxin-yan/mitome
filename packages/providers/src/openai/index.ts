/**
 * Official OpenAI Provider authenticated with an API-key Credential.
 *
 * @module @mitome/providers/openai
 */

import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai";
import { Provider } from "@mitome/core";
import {
  apiKeyClientLayer,
  apiKeyOf,
  apiKeyStatus,
  apiKeyMethods,
} from "../shared/api-key-client.js";
import type { ApiKeyOption } from "../shared/api-key-client.js";
import { defaultApiKeyEnv } from "./defaults.js";
import { transportLayer } from "./transport.js";
import { knownModelIds, knownModelMetadata } from "./models.js";

export { knownModelIds, type KnownModelId } from "./models.js";
export { MissingCredentialError } from "../shared/api-key-client.js";

export interface OpenAiOptions {
  /**
   * The API key: by its name, `env`, read from the environment first, then from the file of that
   * name in the state directory's `secrets`, where signing in stores it (`OPENAI_API_KEY` by
   * default); or the key itself, `value`, handed over by the program.
   */
  readonly apiKey?: ApiKeyOption;
  /** OpenAI Responses API root, primarily for controlled endpoints and proxies. */
  readonly baseUrl?: string;
  /** Response transport; defaults to WebSocket on Bun/Node and HTTP elsewhere. */
  readonly transport?: "http" | "websocket";
}

export const openai = (options: OpenAiOptions = {}) => {
  const apiKey = apiKeyOf(options.apiKey, defaultApiKeyEnv);
  const baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  const client = apiKeyClientLayer(apiKey, baseUrl, OpenAiClient.layer);
  return Provider.make("openai", {
    modelIds: knownModelIds,
    credential: apiKeyStatus(apiKey),
    methods: apiKeyMethods(apiKey),
    // Controlled generation uses the Responses HTTP endpoint in both transports, including the
    // native non-incremental fallback in WebSocket mode.
    provision: (model) =>
      transportLayer(options.transport, OpenAiLanguageModel.layer({ model }), client),
    models: knownModelMetadata,
  });
};
