---
status: accepted
---

# Make a Host a function, and `mitome` a launcher

A Host is a function from a Configuration to a program. On the command line the program is `cli(config, hosts)` from `@mitome/cli`, an Effect that needs nothing more and is run like any program, with `.pipe(BunRuntime.runMain)`. `auth` and `providers` belong to the Configuration, so they are always its subcommands; bare it prints help. `hosts` is a record: each Host in it is mounted under the name its key gives, a subcommand waiting for its name, `(name) => Command.make(name, flags, handler)`, so no Host hard-codes its own name and the person chooses it. `run(config)`, which runs the Agent once, is the first such Host; `auth`, `providers` and `init` cannot be used as keys: `auth` and `providers` are the Configuration's own subcommands, and `init` belongs to the `mitome` launcher. A later Host, such as a server, is another function from a Configuration to a program.

```ts
import { BunRuntime } from "@effect/platform-bun";
import { cli, run } from "@mitome/cli";
import { config } from "./config.ts";

cli(config, { run: run(config) }).pipe(BunRuntime.runMain);
```

What every subcommand shares is the command line's: the root command `mitome`, the version, the platform services, logs and errors on stderr, the exit status and signals. Standard output carries only a Host's result.

The person's own file is the program. Among the files `mitome init` writes are `config.ts`, the Configuration, which any program can import, and `index.ts`, the program above, which mounts `run` on the Configuration's command line. `bun index.ts` runs it as well as `mitome` does.

`mitome` is a launcher. It finds one program file: the directory or file given with `--config`, a directory meaning its `index.ts`, else `index.ts` in the config directory, never the current directory ([ADR-0060](0060-load-one-configuration-and-keep-logins-out-of-it.md)). It runs that file with the Bun from the `bun` package the CLI depends on, and forwards the arguments, signals and exit status. Bun reads nothing from the working directory: no `bunfig.toml`, whose preload would run before the program, and no `.env`. It installs nothing on its own. The launcher tells the program how it was started (`MITOME_COMMAND`), so a command the program prints can be pasted. `mitome init` runs a program of the CLI's own. `BUN_BE_BUN=1 mitome` is Bun itself, which `init` uses to install a Configuration's dependencies.

A Host's options are its arguments, checked by its types, not services a Configuration provides.

## Considered options

- **The binary imports the Configuration's default export**, which this replaces. It needed a handshake that recognised a Configuration by its shape, because the compiled binary carried its own copy of the core and of Effect, and it could not type-check a Host's options. Every failure to import was the loader's to explain.
- **Both at once**: a Host function, and a loader for files that export a Configuration. Two ways to run the same file, and the loader keeps everything above.
- **A manifest that maps commands to entry files.** Rejected for now: `package.json` scripts already name programs, JSON is not type-checked, and the launcher stays as simple as it is.

## Consequences

This replaces how [ADR-0060](0060-load-one-configuration-and-keep-logins-out-of-it.md) loads a Configuration; how one is selected stays. `@mitome/cli` is a library with a launcher, not a compiled binary. A Configuration's dependencies, `@mitome/cli` among them, are its own, installed beside it. The program needs the Bun runtime, because the Host provides Bun's platform services; a library that imports `config.ts` does not.

A program can do anything a program does before or after the Host runs. Nothing checks that a file passed to `mitome` is a Mitome program.
