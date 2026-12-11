import type { Config, Types } from "effect";
import type { Provider } from "@mitome/core";
import type {
  knownModelIds,
  KnownModelId,
  MissingCredentialError,
  UnusableProfileError,
} from "../../src/anthropic/index.js";
import { anthropic } from "../../src/anthropic/index.js";

type Assert<T extends true> = T;

const provider = anthropic();
const configured = anthropic({ apiKey: { env: "WORK_ANTHROPIC_KEY" }, oauth: { profile: "work" } });
type ProvisionError = MissingCredentialError | UnusableProfileError | Config.ConfigError;
const publicContracts: [
  // Provisioning fails without either Credential, with a Claude Console profile it cannot use,
  // or with an unreadable configuration source, and needs nothing further.
  Assert<
    Types.Equals<
      typeof provider,
      Provider.Provider<"anthropic", typeof knownModelIds, ProvisionError>
    >
  >,
  Assert<Types.Equals<typeof configured, typeof provider>>,
  Assert<Types.Equals<string extends KnownModelId ? true : false, false>>,
] = [true, true, true];
void publicContracts;

// @ts-expect-error The sign-in is always on: there is no flag to turn it on.
anthropic({ signIn: true });
