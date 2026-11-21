---
status: accepted
---

# Configure credentials per Provider, by method

A Provider is authenticated by one of two methods, each an option with the same name on every Provider:

- **`apiKey`.** `{ env }` names the key: it is read from the environment first, so a one-off override and CI work, then from the file of that name in `<state directory>/secrets/`, through Effect's `ConfigProvider.fromDir`. `mitome auth login` writes that file, private to the person. `{ value }` is the key itself, a `Redacted` the program hands over; nothing is asked for or stored then.
- **`oauth`.** A sign-in kept by the Provider's own CLI in a place reserved for Mitome: for Anthropic, a profile of `ant` (`mitome` by default, [ADR-0063](0063-sign-in-to-anthropic-through-the-console-profile.md)); for Codex, a Codex home that `codex login` signs in to (`codex` in the state directory by default), whose `auth.json` Mitome reads and refreshes in Codex's own shape. Mitome runs no browser OAuth flow of its own.

```ts
providers: [anthropic({ apiKey: { env: "ANTHROPIC_API_KEY" }, oauth: { profile: "mitome" } })],
```

A Provider lists the methods a person signs in by, each with a label a menu shows, such as "API key" or "Claude Console (ant)". A method may also be **`device`**: another way to get the credential that a method of the Provider already keeps, with no option of its own. Codex's `device` runs `codex login --device-auth` into the same Codex home and file store as its `oauth`, for a machine without a browser, where `codex login` suggests its own device sign-in, which would sign in to another home. A credential got by `device` is reported as `oauth`, and `oauth` signs it out: a method that gets another method's credential has no sign-out of its own.

Every option only configures and has a default, so `openai()`, `anthropic()` and `codex()` work as written, and the default is the option's value, never a different behaviour when the option is left out. A Provider with both methods uses an API key when one is found.

A Configuration has three operations, the same for a library and every Host. `credentials` reports each Provider's credential as data: whether it is ready, by which method, from where, and the methods to sign in by. It reads with the services the Configuration provides, so a key that the Configuration's own `ConfigProvider` supplies is ready. `signIn(id, method)` and `signOut(id, method)` sign in and out. `signIn` may leave out the method when the Provider has only one method, and `signOut` when only one of its methods signs out. One list in `@mitome/core`, `Provider.methodNames`, names the methods, for the types and for a Host's flag. The terminal Host asks for the Provider and then its method, by label, skipping a question that has one answer. A sign-in talks to the person through the `Interaction` service, `show` and `ask`, which the Host supplies as it supplies the Approver.

A Provider's error states the fact, as `OPENAI_API_KEY is not set.`, and names no command, because its caller may have none. The Host adds the command that fixes it. `mitome init` writes out the defaults that are constants, such as the name of the key and of the profile, so a setting is seen where it would be changed, and leaves a directory that depends on the machine to its default: a Configuration is kept in Git and reused elsewhere.

## Considered options

- **Explicit options only, with no defaults.** Every Configuration would spell out what nearly every one wants, and leaving an option out would mean something.
- **A credential store as a Layer in `provide`.** Where a key comes from would depend on services that are not visible at the Provider, and every Configuration would need one.
- **`signIn: true` flags** that turn a method on. A method that is not configured is still reached by its defaults, so a flag only adds a state.
- **Flat option names** such as `apiKeyEnv` and `profile`. They do not say which method an option belongs to, and they grow with every method.
- **"Way" for a method.** pi and opencode both say "method", as in `opencode auth login anthropic --method key`.
- **Reading the everyday `~/.codex` login, read-only.** Codex refreshes and rewrites that file itself; two writers of one refresh token log each other out.
- **Passing arguments through to the Provider's CLI**, such as `--device-auth`. A Host could not say what they do, and a library caller could not ask for them; a method is both.
- **Detecting a machine without a browser** to choose the device code. Detection guesses wrong over SSH and in containers; the person knows.
- **Keeping Mitome's own OAuth flow for Codex.** It ran a localhost callback server and presented Codex's client as Mitome's, which `codex login` already does as OpenAI ships it.

## Consequences

This replaces the credential descriptor and the Auth capability module, and the API key read only from the environment ([ADR-0060](0060-load-one-configuration-and-keep-logins-out-of-it.md)): a key may now be stored, in the state directory. Signing in with `oauth` needs the Provider's CLI installed. Reading the credentials builds the services the Configuration provides, once for each read. A key is never shown by a status and never printed by an error.
