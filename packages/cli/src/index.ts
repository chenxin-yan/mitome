/**
 * The terminal Host: `terminal(configuration)` is the program that opens a Configuration's Agent in
 * the terminal, and runs it once with `run`, lists its Providers with `providers` and signs in and
 * out with `auth`, as its command line says.
 *
 * @module @mitome/cli
 */
import type { Provider } from "@mitome/core";
import type { Effect } from "effect";
import { type TerminalConfiguration, terminalCli } from "./commands.js";
import { asProgram } from "./program.js";

export type { TerminalConfiguration } from "./commands.js";

/**
 * The terminal Host for `configuration`, as a program: run it with
 * `.pipe(BunRuntime.runMain)`. It reads the process's arguments; with none it opens the terminal,
 * and `run`, `providers` and `auth` are its subcommands. It provides its own platform services, writes only the result to stdout and
 * diagnostics to stderr, ends with the exit status of what failed, and ends within `--grace` of a
 * signal (exit 130).
 */
export const terminal = <
  Providers extends ReadonlyArray<Provider.AnyProvider>,
  Input,
  A,
  E,
  ROut,
  ES,
  EA,
  EParse,
  RParse extends ROut,
  ERender,
  RRender extends ROut,
>(
  configuration: TerminalConfiguration<
    Providers,
    Input,
    A,
    E,
    ROut,
    ES,
    EA,
    EParse,
    RParse,
    ERender,
    RRender
  >,
): Effect.Effect<void, Error> => asProgram(terminalCli(configuration));
