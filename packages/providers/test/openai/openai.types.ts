import { Redacted } from "effect";
import type { Config, Types } from "effect";
import type { Provider } from "@mitome/core";
import type {
  knownModelIds,
  KnownModelId,
  MissingCredentialError,
  OpenAiOptions,
} from "../../src/openai/index.js";
import { openai } from "../../src/openai/index.js";

type Assert<T extends true> = T;

const publicContracts: [
  Assert<
    // Provisioning fails with the missing-key message or an unreadable configuration source and
    // needs nothing further.
    Types.Equals<
      typeof openai,
      (
        options?: OpenAiOptions,
      ) => Provider.Provider<
        "openai",
        typeof knownModelIds,
        MissingCredentialError | Config.ConfigError,
        never
      >
    >
  >,
  Assert<Types.Equals<string extends KnownModelId ? true : false, false>>,
] = [true, true];
void publicContracts;

// An API key is named by `env` or handed over as a Redacted `value`, never both.
openai({ apiKey: { value: Redacted.make("sk") } });
// @ts-expect-error A key handed over is Redacted, not a plain string.
openai({ apiKey: { value: "sk" } });
// @ts-expect-error A key is named or handed over, not both.
openai({ apiKey: { env: "OPENAI_API_KEY", value: Redacted.make("sk") } });
