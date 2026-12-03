import { join } from "node:path";
import { Mitome } from "@mitome/core";
import { anthropic } from "@mitome/providers/anthropic";
import { openai } from "@mitome/providers/openai";
import { codex } from "@mitome/providers/openai-codex";
import { agent } from "./agent.ts";

/** The git-ignored sandbox the development Configuration keeps its state in. */
const devHome = join(import.meta.dirname, "..", "..", ".dev-home");

export const config = Mitome.make({
  agent,
  providers: [openai(), codex({ oauth: { home: join(devHome, "codex") } }), anthropic()],
  model: "openai-codex/gpt-6.2-sol",
});
