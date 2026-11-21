// Hand-maintained hints: the undocumented backend has no safe model-discovery API.
// Source: https://developers.openai.com/codex/models, and for the ids that page does not spell out
// the catalog bundled with Codex CLI 0.172.0 (verified 2026-12-03).
/** Codex Model ids for a ChatGPT sign-in, offered as completions; not a closed catalog. */
export const knownModelIds = [
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6-sol",
  "gpt-6-astra",
  "gpt-6-luna",
] as const;

/** One id from `knownModelIds`. */
export type KnownModelId = (typeof knownModelIds)[number];
