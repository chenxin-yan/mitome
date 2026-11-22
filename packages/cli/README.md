# @mitome/cli

The command line of a Configuration and the `mitome` launcher.

`cli(config, hosts)` is the command line of a Configuration made with `Mitome.make` from `@mitome/core`, as a program: `auth status|login|logout` and `providers` are always its subcommands, and each Host in `hosts` is one more, under its key; no key may be `auth`, `providers` or `init`, because `auth` and `providers` are the Configuration's own subcommands and `init` belongs to the `mitome` launcher. `run(config)` is the Host that runs the Agent once. It provides its own platform services and reads the process's arguments; run it as `cli(config, { run: run(config) }).pipe(BunRuntime.runMain)`. A Host of your own is a `CommandLineHost`, a function from the name it is mounted under to an Effect CLI command: `(name) => Command.make(name, flags, handler)`. `cli` does not exit the process itself, so what a program runs after it still runs, except that `run` exits the process with status 1 when its shutdown outlasts the `--grace` duration.

`mitome` runs one program with Bun, from the `bun` package: `--config` selects a directory (its `index.ts`) or a file, else `index.ts` in the config directory (`$MITOME_HOME`, else `$XDG_CONFIG_HOME/mitome`, by default `~/.config/mitome`). It never searches the current directory, and Bun reads no `bunfig.toml` or `.env` from it. Every other argument goes to the program, and signals and the exit status come back.

`mitome init` writes the default Configuration into the config directory: `agent.ts` (an Agent with a `dice` Extension and its `roll` Tool), `config.ts` (the Configuration), `index.ts` (the program), `package.json`, `tsconfig.json`, `.gitignore` and a README. It asks for the Provider (`openai`, `openai-codex` or `anthropic`) and one of its Models on a terminal, or takes `--provider` and `--model`, and refuses a config directory that is not empty. It then installs the dependencies there with Bun (`BUN_BE_BUN=1 mitome install`), unless `--no-install` is given.

```text
mitome init [--provider <id>] [--model <id>] [--no-install]
mitome [--config <path>] run [--provider <id>] [--model <provider/model>] [--grace <duration>] [--continue[=<id>]] [input]
mitome [--config <path>] providers
mitome [--config <path>] auth status|login|logout [<provider>] [--method apiKey|oauth|device]
```

`auth` calls the Configuration's `credentials`, `signIn` and `signOut`: on a terminal, `auth login` asks for the Provider, then for its method by label (`API key`, `ChatGPT, with a device code`, …), skipping a question that `<provider>`, `--method` or a single choice answers. See the [CLI guide](https://mitome.sh/docs/cli).
