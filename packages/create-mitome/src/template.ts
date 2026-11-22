/**
 * The pieces `create-mitome` and `mitome init` share: the questions both ask and the example Agent
 * both write. Not a supported API: it carries no stability guarantee and may change in any release.
 *
 * @internal
 */
import packageJson from "../package.json" with { type: "json" };
import { catalogVersions, providerDefaults } from "./model-hints.js";
import type { knownModelIds } from "./model-hints.js";

/** Generated Model hints per Provider, offered before the custom Model id escape. */
export { knownModelIds } from "./model-hints.js";

export type ProviderId = keyof typeof knownModelIds;

/**
 * A first-party Provider as the prompt offers it and as generated source wires it in, by its
 * defaults. `apiKey.env` names the API key it reads, absent when it takes none; `oauth.where` says
 * where its OAuth sign-in is kept, if it has one. With both, an API key wins when one is found.
 */
export type ProviderChoice = {
  readonly id: ProviderId;
  readonly label: string;
  readonly import: string;
  readonly factory: string;
  /** A comment written above `factory`, for a default that it leaves out. */
  readonly note?: string;
} & (
  | { readonly apiKey: { readonly env: string }; readonly oauth?: never }
  | { readonly apiKey?: never; readonly oauth: { readonly where: string } }
  | { readonly apiKey: { readonly env: string }; readonly oauth: { readonly where: string } }
);

// The Providers' defaults that mean the same on every machine, written out so that a setting is
// seen where it would be changed. A directory that depends on the machine is left to its default.
const { openAiApiKeyEnv, anthropicApiKeyEnv, anthropicProfile, codexHome } = providerDefaults;

/** The Providers offered, in prompt order; the first is the default. */
export const providerChoices: ReadonlyArray<ProviderChoice> = [
  {
    id: "openai",
    label: "OpenAI API",
    import: 'import { openai } from "@mitome/providers/openai";',
    factory: `openai({ apiKey: { env: ${JSON.stringify(openAiApiKeyEnv)} } })`,
    apiKey: { env: openAiApiKeyEnv },
  },
  {
    id: "openai-codex",
    label: "OpenAI Codex (ChatGPT)",
    import: 'import { codex } from "@mitome/providers/openai-codex";',
    factory: "codex()",
    note: "Its sign-in is kept under Mitome's state directory; oauth: { home } moves it.",
    oauth: { where: `\`${codexHome}\` in Mitome's state directory` },
  },
  {
    id: "anthropic",
    label: "Anthropic API",
    import: 'import { anthropic } from "@mitome/providers/anthropic";',
    factory: `anthropic({ apiKey: { env: ${JSON.stringify(anthropicApiKeyEnv)} }, oauth: { profile: ${JSON.stringify(anthropicProfile)} } })`,
    apiKey: { env: anthropicApiKeyEnv },
    oauth: { where: `the \`${anthropicProfile}\` profile of Anthropic's CLI, \`ant\`` },
  },
];

export interface Choice<A> {
  readonly label: string;
  readonly value: A;
}

export const customModel = Symbol("custom-model");

export const modelChoices = (
  knownModelIds: ReadonlyArray<string>,
): ReadonlyArray<Choice<string | typeof customModel>> => [
  ...knownModelIds.map((model) => ({ label: model, value: model })),
  { label: "Custom model ID", value: customModel },
];

export const validateModelId = (model: string): string | undefined => model.trim() || undefined;

/** The dependencies a generated project pins: this release of Mitome and the Effect it is built on. */
export const pinnedDependencies = {
  "@mitome/core": packageJson.version,
  "@mitome/providers": packageJson.version,
  effect: catalogVersions.effect,
} as const;

/** The dev dependencies a generated project pins to type-check itself: the workspace's TypeScript and Node types. */
export const pinnedDevDependencies = {
  "@types/node": catalogVersions["@types/node"],
  typescript: catalogVersions.typescript,
} as const;

/** The `.gitignore` both generators write. */
export const gitignoreSource = "node_modules/\n";

/** The example Agent's module (`agent.ts`): `export const agent`, with a `dice` Extension whose `roll` Tool needs Approval. */
export const exampleAgentSource = `import { Random, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { Agent, Extension } from "@mitome/core";

const Roll = Tool.make("roll", {
  description: "Roll a die with the given number of sides.",
  parameters: Schema.Struct({ sides: Schema.Int.check(Schema.isGreaterThan(1)) }),
  success: Schema.Int,
  needsApproval: true,
});
const DiceToolkit = Toolkit.make(Roll);

const dice = Extension.make("dice", {
  tools: DiceToolkit,
  handlers: DiceToolkit.of({ roll: ({ sides }) => Random.nextIntBetween(1, sides) }),
  instructions: "Use roll when the user asks for a random number.",
});

export const agent = Agent.make({
  instructions: "You are a helpful Agent.",
  use: [dice],
});
`;
