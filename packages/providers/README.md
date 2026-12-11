# @mitome/providers

Current first-party Provider subpaths: `@mitome/providers/anthropic`, `@mitome/providers/openai`, `@mitome/providers/openai-compatible`, and `@mitome/providers/openai-codex`. There is no root import. Codex uses an unofficial ChatGPT endpoint and remains best-effort.

Each factory returns a `@mitome/core` Provider to list in a Configuration, for example `Mitome.make({ agent, providers: [openai()], model: "openai/gpt-5.6" })`; see [Agents and Configurations](https://mitome.sh/docs/agents#credentials). Every option only configures and has a default. Each method to authenticate is one option with the same name on every Provider:

```ts
openai({ apiKey: { env: "WORK_OPENAI_KEY" } });
anthropic({ apiKey: { env: "WORK_ANTHROPIC_KEY" }, oauth: { profile: "work" } });
codex({ oauth: { home: "~/work/codex-home" } });
openai({ apiKey: { value: Redacted.make(keyFromMyStore) } });
```

`apiKey: { env }` names an API key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY` by default): it is read from the environment first, then from `<state directory>/secrets/<NAME>`, through Effect's `ConfigProvider.fromDir`, behind any `ConfigProvider` the Configuration provides. Signing in with `apiKey` asks for the key and stores that file. `apiKey: { value }` is a key the program hands over, as an Effect `Redacted`. `openaiCompatible({ apiKey })` names none by default. No credential found fails provisioning the Model with `MissingCredentialError`; an error of the configuration source stays a `ConfigError`.

`oauth` is a sign-in kept by the Provider's own CLI. `anthropic()` reads the Claude Console sign-in of `oauth.profile` (`mitome` by default) when no API key is found; signing in runs Anthropic's CLI, [`ant`](https://github.com/anthropics/anthropic-cli), `ant auth login --profile=<profile>`, which also makes that profile `ant`'s active one. The profile is found as Anthropic's SDK finds it (`ANTHROPIC_CONFIG_DIR`, else `$XDG_CONFIG_HOME/anthropic` or `~/.config/anthropic`, on Windows `%APPDATA%\Anthropic`; a relative one is refused) and its token refreshed as the SDK does, under a lock beside the credentials file; its tokens go only to an https host, or http on this machine, and the refresh token only to its issuer. A profile that cannot be used fails provisioning with `UnusableProfileError`, which says what to fix. `codex()` signs in with OpenAI's own `codex login`, or `codex login --device-auth` (the `device` method, for a machine without a browser), into the Codex home `oauth.home` (`codex` in the state directory by default, reserved for Mitome) and reads and refreshes `<home>/auth.json` in Codex's own shape; a token exchange never follows a redirect. Mitome runs no browser OAuth flow of its own. The Claude subscription sign-in (claude.ai) is not supported.

Each Provider reports its credential (`provider.credential`) and carries its methods to sign in by (`provider.methods`), each with a `label`; a Configuration runs them as `credentials`, `signIn(id, method)` and `signOut(id, method)`, talking to the person through the Host's `Interaction`. A missing credential fails with a short `MissingCredentialError` that states only what is missing; the Host says how to sign in.

Anthropic sends Tools without strict schema validation, because a request may carry at most 20 strict Tools; annotate a Tool with `Tool.Strict` to make it strict. `generateObject` still asks capable Models for Anthropic's native JSON output format. Every request asks Anthropic to cache its prefix (automatic prompt caching, with the default 5-minute lifetime); Anthropic bills cache writes and reads at their own rates, and a prompt shorter than the Model's minimum cacheable length is processed without caching.
