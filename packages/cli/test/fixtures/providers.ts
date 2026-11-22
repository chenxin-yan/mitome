// The Providers the default Configuration declares, whose sign-ins run whatever `codex` and `ant`
// are on PATH.
import { anthropic } from "@mitome/providers/anthropic";
import { openai } from "@mitome/providers/openai";
import { codex } from "@mitome/providers/openai-codex";
import { Agent, Mitome } from "@mitome/core";

export const config = Mitome.make({
  agent: Agent.make({}),
  providers: [openai(), codex(), anthropic()],
});
