# Mitome

A TypeScript library and command line for user-defined AI Agents, built on Effect.

**Prerelease: the Effect-native `@mitome/sdk` and CLI are not yet on npm.** Implemented today, in one process: an Agent described as data with `Agent.make` and `Extension.make`, a Configuration that names it with its Providers and Model (`Mitome.make`), Sessions that run it (`Session.make(agent)`), OpenAI, OpenAI-compatible, Codex and Anthropic Providers, the `mitome` command (`mitome run` runs a Configuration once, and bare `mitome` prints help), conversations kept in files that `mitome run --continue` picks up again (`@mitome/transcripts`, opt-in), and two ways to start: `mitome init` writes the default Configuration for the `mitome` command, and `npm create mitome` writes an application that embeds an Agent. Streaming, Channels and first-party Extensions are not implemented yet.

- [Documentation](https://mitome.sh/docs): [Agents and Configurations](https://mitome.sh/docs/agents), [CLI](https://mitome.sh/docs/cli) and [contributing](https://mitome.sh/docs/contributing).
- [MVP plan](docs/plans/mvp-plan.md): what this stack implements and what comes after.
- [Library plan](docs/plans/effect-native-library.md): what comes after the MVP, in order, and the rules that work keeps.
- [Architecture decisions](docs/adr), from [ADR-0058](docs/adr/0058-describe-an-agent-as-data-and-run-it-through-a-configuration.md) to [ADR-0070](docs/adr/0070-configure-credentials-per-provider-by-method.md) for the current design.

MIT licensed; see [LICENSE](LICENSE).
