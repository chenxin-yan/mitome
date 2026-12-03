/**
 * The terminal Host: `terminal(configuration, { keys })` is the program that opens a Configuration's
 * Agent in the terminal, and runs it once with `run`, lists its Providers with `providers` and
 * signs in and out with `auth`, as its command line says.
 *
 * @module @mitome/cli
 */
import type { Provider } from "@mitome/core";
import type { Effect } from "effect";
import { terminalCli } from "./commands.js";
import type { TerminalConfiguration } from "./commands.js";
import { asProgram } from "./program.js";
import { controls } from "./terminal/options.js";
import type { TerminalOptions } from "./terminal/options.js";

export type { TerminalConfiguration } from "./commands.js";
export type { Binding, Control, TerminalOptions } from "./terminal/options.js";

const host = <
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
  options: TerminalOptions,
): Effect.Effect<void, Error> => asProgram(terminalCli(configuration, options));

/**
 * The terminal Host for `configuration`, as a program: run it with
 * `.pipe(BunRuntime.runMain)`. It reads the process's arguments; with none it opens the terminal,
 * which binds `options.keys`, and `run`, `providers` and `auth` are its subcommands. It provides
 * its own platform services, writes only the result to stdout and diagnostics to stderr, ends
 * with the exit status of what failed, and ends within `--grace` of a signal (exit 130). The
 * controls a key can be bound to are `terminal.submit`, `terminal.newline` and
 * `terminal.interrupt`.
 */
export const terminal: typeof host & Readonly<typeof controls> = Object.assign(host, controls);
