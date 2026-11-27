import type { Provider } from "@mitome/core";
import type { Types } from "effect";
import type { AiError } from "effect/ai";
import type {
  knownModelIds,
  KnownModelId,
  MissingCredentialError,
} from "../../src/openai-codex/index.js";
import { codex } from "../../src/openai-codex/index.js";

type Assert<T extends true> = T;
const provider = codex();
const shared = codex({ oauth: { home: "~/.codex" } });
const publicContracts: [
  Assert<Types.Equals<string extends KnownModelId ? true : false, false>>,
  // Provisioning fails without a state directory for its default file, or with a native credential
  // AiError, and the Provider signs in.
  Assert<
    Types.Equals<
      typeof provider,
      Provider.Provider<
        "openai-codex",
        typeof knownModelIds,
        MissingCredentialError | AiError.AiError,
        never
      >
    >
  >,
  Assert<Types.Equals<typeof shared, typeof provider>>,
] = [true, true, true];
void publicContracts;

// @ts-expect-error The Codex home is a path.
codex({ oauth: { home: true } });
