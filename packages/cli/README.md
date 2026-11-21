# @mitome/cli

The terminal Host and the `mitome` launcher.

`terminal(configuration)` is the program for a Configuration made with `Mitome.make` from `@mitome/core`: with no arguments it opens the terminal, and `run`, `providers` and `auth status|login|logout` are its subcommands. It provides its own platform services and reads the process's arguments; run it as `terminal(config).pipe(BunRuntime.runMain)`. It never exits the process itself, so what a program runs after it still runs.

`mitome` runs one program with Bun, from the `bun` package: `--config` selects a directory (its `index.ts`) or a file, else `index.ts` in the config directory (`$MITOME_HOME`, else `$XDG_CONFIG_HOME/mitome`, by default `~/.config/mitome`). It never searches the current directory, and Bun reads no `bunfig.toml` or `.env` from it. Every other argument goes to the program, and signals and the exit status come back.

```text
mitome [--config <path>] [--provider <id>] [--model <provider/model>] [--grace <duration>] [--continue[=<id>]]
mitome [--config <path>] run [--provider <id>] [--model <provider/model>] [--grace <duration>] [--continue[=<id>]] [input]
mitome [--config <path>] providers
mitome [--config <path>] auth status|login|logout [<provider>] [--method apiKey|oauth|device]
```

`auth` calls the Configuration's `credentials`, `signIn` and `signOut`: on a terminal, `auth login` asks for the Provider, then for its method by label (`API key`, `ChatGPT, with a device code`, …), skipping a question that `<provider>`, `--method` or a single choice answers. See the [CLI guide](https://mitome.sh/docs/cli).
