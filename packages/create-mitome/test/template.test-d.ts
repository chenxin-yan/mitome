import type { ProviderChoice } from "../src/template.js";

const common = { id: "openai", label: "OpenAI API", import: "", factory: "openai()" } as const;

export const providerChoices: ReadonlyArray<ProviderChoice> = [
  // @ts-expect-error a Provider must say how to authenticate
  { ...common },
  // @ts-expect-error an OAuth sign-in says where it is kept
  { ...common, oauth: {} },
];
