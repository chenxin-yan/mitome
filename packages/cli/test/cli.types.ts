// Compile-only fixture: the @ts-expect-error lines are the negative controls.
import { Console } from "effect";
import { Command } from "effect/cli";
import { cli } from "../src/cli.ts";
import type { CommandLineHost } from "../src/cli.ts";
import { run } from "../src/run.ts";
import { config } from "./fixtures/config/config.ts";

/** A Host a person writes: a subcommand waiting for its name. */
const hello: CommandLineHost = (name) => Command.make(name, {}, () => Console.log("hello"));

export const mounted = cli(config, { run: run(config), hello });
// @ts-expect-error `auth` is a subcommand of every command line.
export const auth = cli(config, { auth: run(config) });
// @ts-expect-error `providers` is a subcommand of every command line.
export const providers = cli(config, { providers: hello });
// @ts-expect-error `init` belongs to the `mitome` launcher, which never reaches the program for it.
export const init = cli(config, { init: hello });
