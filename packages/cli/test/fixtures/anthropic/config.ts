// Configurations with the real Anthropic Provider, whose sign-in runs whatever `ant` is on PATH.
import { anthropic } from "@mitome/providers/anthropic";
import { Agent, Mitome } from "@mitome/core";

export const config = Mitome.make({
  agent: Agent.make({}),
  providers: [anthropic()],
});

/** Reading a profile other than `mitome`. */
export const work = Mitome.make({
  agent: Agent.make({}),
  providers: [anthropic({ oauth: { profile: "work" } })],
});
