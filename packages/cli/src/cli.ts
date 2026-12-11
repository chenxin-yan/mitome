import type { Provider } from "@mitome/core";
import { Console, Effect, Predicate } from "effect";
import { CliOutput, Command } from "effect/cli";
import cliPackage from "../package.json" with { type: "json" };
import { auth } from "./auth.js";
import type { AuthConfiguration } from "./auth.js";
import { asProgram } from "./program.js";
import type { ProgramServices } from "./program.js";
import { providers } from "./providers.js";
import type { ProvidersConfiguration } from "./providers.js";

/**
 * A Host mounted on the command line: a subcommand waiting for its name, which is the key it is
 * given under in `cli`'s hosts. It may use the platform's services and a Scope.
 */
export type CommandLineHost = (
  name: string,
) => Command.Command<string, never, unknown, unknown, ProgramServices>;

/**
 * The names a Host cannot be mounted under: `auth` and `providers` are the Configuration's own
 * subcommands, and the `mitome` launcher runs `init` itself before any Configuration is loaded.
 */
type ReservedSubcommands = {
  readonly auth?: never;
  readonly init?: never;
  readonly providers?: never;
};

/**
 * Help asked for goes to stdout; an invalid invocation's help and errors go to stderr, so stdout
 * carries only a Host's result.
 */
const presenter: CliOutput.Presenter = {
  present: (event) =>
    Predicate.isTagged(event, "InvalidInvocation")
      ? Effect.gen(function* () {
          const formatter = yield* CliOutput.Formatter;
          yield* Console.error(formatter.formatHelpDoc(event.helpDoc));
          yield* Console.error(formatter.formatErrors(event.errors));
        })
      : CliOutput.defaultPresenter.present(event),
};

/**
 * The command line of `configuration` with `hosts` mounted under their keys, reading its arguments
 * from `args`; `cli` runs it as a program.
 */
export const commandLine = <
  Providers extends ReadonlyArray<Provider.Any>,
  Hosts extends Record<string, CommandLineHost>,
>(
  configuration: AuthConfiguration<Providers> & ProvidersConfiguration,
  hosts: Hosts & ReservedSubcommands,
) => {
  const mounted = Object.entries(hosts).map(([name, host]) => {
    if (name === "" || /\s/.test(name) || name.startsWith("-")) {
      throw new TypeError(
        `Cannot mount a Host under "${name}": a subcommand's name must be non-empty, without whitespace and not start with "-"`,
      );
    }
    return host(name);
  });
  const command = Command.make("mitome").pipe(
    Command.withDescription("Run the Agent and manage its Providers' sign-ins"),
    Command.withSubcommands([...mounted, providers(configuration), auth(configuration)]),
  );
  const runCommand = Command.runWith(command, { version: cliPackage.version });
  return (args: ReadonlyArray<string>) =>
    runCommand(args).pipe(Effect.provideService(CliOutput.Presenter, presenter));
};

/**
 * The command line of `configuration`, as a program: run it with `.pipe(BunRuntime.runMain)`. It
 * reads the process's arguments; each of `hosts` is a subcommand under its key, beside `auth` and
 * `providers`, and bare it prints help. No key may be `auth`, `providers` or `init`: `auth` and
 * `providers` are the Configuration's own subcommands, and `init` belongs to the `mitome` launcher.
 * It provides its own platform services, writes only a Host's result to stdout and diagnostics to
 * stderr, and ends with the exit status of what failed.
 */
export const cli = <
  Providers extends ReadonlyArray<Provider.Any>,
  Hosts extends Record<string, CommandLineHost>,
>(
  configuration: AuthConfiguration<Providers> & ProvidersConfiguration,
  hosts: Hosts & ReservedSubcommands,
): Effect.Effect<void, Error> => asProgram(commandLine(configuration, hosts));
