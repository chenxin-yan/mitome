# create-mitome

Scaffolds an application that embeds a Mitome Agent as a library: `src/agent.ts` describes the Agent with `Agent.make` and one small Extension with one Tool, and `src/main.ts` runs one Turn of it with a first-party Provider from `@mitome/providers` (OpenAI, OpenAI Codex or Anthropic). It provides no `Approver`, so a Tool Call that needs Approval is denied and the Model is told; an application that asks someone provides its own.

```sh
npm create mitome my-app
```

The generated README says how to set the credential and run it (`npm start -- "roll a die"`). For a personal Agent on the command line instead, use `mitome init` from `@mitome/cli`.

The `create-mitome/template` export is internal plumbing with no stability guarantee.
