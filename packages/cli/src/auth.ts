import { Interaction, InteractionError, Provider } from "@mitome/core";
import type { Mitome } from "@mitome/core";
import {
  Cause,
  Console,
  Effect,
  Option,
  Predicate,
  Queue,
  Redacted,
  Runtime,
  Scope,
  Stdio,
  Stream,
} from "effect";
import { Argument, Command, Flag, Prompt } from "effect/cli";
import { describe, runtimeError, userError } from "./errors.js";
import { shell, shellCommand } from "./shell.js";

/** Line input for a sign-in, opened only if it asks for a line, until `scope` closes. */
const lineInput = (stdio: Stdio.Stdio, scope: Scope.Scope) =>
  Effect.map(
    Effect.cached(
      stdio.stdin.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        // Bounded, so a long pipe is read only as fast as the sign-in asks for lines.
        Stream.toQueue({ capacity: 16 }),
        Scope.provide(scope),
      ),
    ),
    (lines) =>
      lines.pipe(
        Effect.flatMap(Queue.take),
        Effect.catchIf(Cause.isDone, () => Effect.undefined),
        Effect.mapError(
          (error) =>
            new InteractionError({
              message: `Could not read standard input: ${describe(runtimeError(error))}`,
              cause: runtimeError(error),
            }),
        ),
      ),
  );

const method = Flag.Literals("method", Provider.methodNames).pipe(
  Flag.withDescription("The method to sign in by, when the Provider has more than one"),
  Flag.optional,
);
const providerArgument = Argument.String("provider").pipe(
  Argument.withDescription("Provider id"),
  Argument.optional,
);

/**
 * The command this program was started as, without its subcommand, for a command a person can
 * paste: what the launcher says in `MITOME_COMMAND`, else Bun running this program's file.
 */
const startedAs = process.env.MITOME_COMMAND ?? shellCommand(["bun", process.argv[1] ?? ""], shell);

/** The command that signs in to `id`. */
export const signInCommand = (id: string) => `${startedAs} auth login ${id}`;

/**
 * What `auth` uses of a Configuration made by `Mitome.make`, with the Providers it was made with:
 * their credentials and sign-ins.
 */
export interface AuthConfiguration<Providers extends ReadonlyArray<Provider.Any>> {
  readonly providers?: Providers;
  readonly credentials: Effect.Effect<ReadonlyArray<Mitome.ProviderCredential>>;
  readonly signIn: Mitome.Configuration<unknown, Providers, unknown>["signIn"];
  readonly signOut: Mitome.Configuration<unknown, Providers, unknown>["signOut"];
}

/** The `auth` subcommand: `status`, `login` and `logout` for the Configuration's Providers. */
export const auth = <Providers extends ReadonlyArray<Provider.Any>>(
  configuration: AuthConfiguration<Providers>,
) => {
  const declared: ReadonlyArray<Providers[number]> = configuration.providers ?? [];

  const unknownProvider = (id: string) =>
    userError(
      `Unknown Provider "${id}"; declared: ${declared.map((p) => p.id).join(", ") || "none"}`,
    );

  /**
   * One line per Provider, aligned: its state, the method and source of a ready credential, else
   * the command that signs in, if it has a method to sign in by. Where it is kept is shown only
   * when one Provider was asked for.
   */
  const statusLines = (shown: ReadonlyArray<Mitome.ProviderCredential>, one: boolean) => {
    const width = Math.max(...shown.map(({ id }) => id.length)) + 3;
    return shown.map((status) =>
      [
        status.id.padEnd(width),
        (status.ready ? "ready" : status.problem === undefined ? "missing" : "unusable").padEnd(9),
        status.ready
          ? `${(status.method ?? "").padEnd(8)}${[status.source, one ? status.where : undefined].filter(Predicate.isNotUndefined).join("  ")}`
          : (status.problem ?? (status.methods.length > 0 ? signInCommand(status.id) : "")),
      ]
        .join("")
        .trimEnd(),
    );
  };

  /** Each Provider's credential, or the named one's. */
  const authStatus = (providerId: Option.Option<string>) =>
    Effect.gen(function* () {
      const credentials = yield* configuration.credentials;
      const shown = Option.isSome(providerId)
        ? credentials.filter(({ id }) => id === providerId.value)
        : credentials;
      if (Option.isSome(providerId) && shown.length === 0) {
        return yield* unknownProvider(providerId.value);
      }
      yield* Console.log(
        shown.length === 0
          ? "No Providers declared."
          : statusLines(shown, Option.isSome(providerId)).join("\n"),
      );
    });

  /**
   * The Provider and the method to sign in or out by: as the command names them, or, on a
   * terminal, picked in two steps, the Provider and then its method, each skipped when there is one
   * choice. Signing out offers only the methods that keep their own credential. Off a terminal, a
   * method left open is named by the Configuration's own error.
   */
  const choose = (
    question: string,
    out: boolean,
    providerId: Option.Option<string>,
    method: Option.Option<Provider.Method>,
  ) =>
    Effect.gen(function* () {
      const named = Option.getOrUndefined(providerId);
      const found = named === undefined ? undefined : declared.find(({ id }) => id === named);
      if (named !== undefined && found === undefined) {
        return yield* unknownProvider(named);
      }
      const wanted = Option.getOrUndefined(method);
      const offered = (provider: Provider.Any) =>
        provider.methods.filter(
          ({ name, signOut }) =>
            (!out || signOut !== undefined) && (wanted === undefined || name === wanted),
        );
      const stdio = yield* Stdio.Stdio;
      const asking = (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal);
      if (found === undefined && !asking) {
        return yield* userError(
          `Name a Provider: ${declared.map(({ id }) => id).join(", ") || "none declared"}`,
        );
      }
      // Read only when a list shows it.
      const credentials = yield* Effect.cached(configuration.credentials);
      const pick = <A>(message: string, choices: ReadonlyArray<{ title: string; value: A }>) =>
        Prompt.run(Prompt.Select({ message, choices })).pipe(
          Effect.mapError(() => userError("Nothing chosen.")),
        );
      const eligible = declared.filter((candidate) => offered(candidate).length > 0);
      const states = found === undefined && eligible.length > 1 ? yield* credentials : [];
      const provider =
        found ??
        (eligible.length <= 1
          ? eligible[0]
          : yield* pick(
              question,
              eligible.map((candidate) => ({
                title: `${candidate.id}${states.find(({ id }) => id === candidate.id)?.ready === true ? " (ready)" : ""}`,
                value: candidate,
              })),
            ));
      if (provider === undefined) {
        return yield* userError(
          wanted === undefined
            ? "No Provider to sign in to."
            : `No Provider has the ${wanted} method.`,
        );
      }
      const methods = offered(provider);
      if (wanted !== undefined || methods.length <= 1 || !asking) {
        return { id: provider.id, method: wanted };
      }
      const state = (yield* credentials).find(({ id }) => id === provider.id);
      return {
        id: provider.id,
        method: yield* pick(
          provider.id,
          methods.map(({ name, label }) => ({
            title: `${label}${state?.ready === true && state.method === name ? " (ready)" : ""}`,
            value: name,
          })),
        ),
      };
    });

  /** A sign-in that fails, as the command's failure: its exit status kept, if it has one. */
  const failed = (cause: Error) => {
    // A sign-in that ran a program fails with its exit status; the command exits with it, but
    // never with success or a status the system would truncate.
    const status = Runtime.getErrorExitCode(cause);
    return Object.assign(userError(describe(cause)), {
      [Runtime.errorExitCode]:
        Number.isInteger(status) && status >= 1 && status <= 255 ? status : 1,
    });
  };

  /**
   * Signs in to the chosen Provider by the chosen method, asking the person on the terminal, or
   * reading the answer from standard input with the question on standard error. The sign-in may
   * need network access and a browser, and is interrupted when the command is.
   */
  const signIn = (providerId: Option.Option<string>, method: Option.Option<Provider.Method>) =>
    Effect.gen(function* () {
      const chosen = yield* choose("Sign in to", false, providerId, method);
      const stdio = yield* Stdio.Stdio;
      const read = yield* lineInput(stdio, yield* Scope.Scope);
      const onTerminal = yield* stdio.stdinIsTerminal;
      const terminal = yield* Effect.context<Prompt.Environment>();
      yield* configuration.signIn(chosen.id, chosen.method).pipe(
        Effect.provideService(Interaction, {
          show: (line) => Console.log(line),
          // On a terminal the prompt hides a secret as it is typed; a pipe gives its next line.
          ask: (question, options) =>
            onTerminal
              ? Prompt.run(
                  options?.hidden === true
                    ? Prompt.map(Prompt.Password({ message: question }), Redacted.value)
                    : Prompt.String({ message: question }),
                ).pipe(
                  Effect.orElseSucceed(() => undefined),
                  Effect.provideContext(terminal),
                )
              : Effect.andThen(Console.error(question), read),
        }),
        Effect.mapError(failed),
      );
    }).pipe(Effect.scoped);

  const signOut = (providerId: Option.Option<string>, method: Option.Option<Provider.Method>) =>
    Effect.gen(function* () {
      const chosen = yield* choose("Sign out of", true, providerId, method);
      yield* configuration.signOut(chosen.id, chosen.method).pipe(Effect.mapError(failed));
      yield* Console.log("Signed out.");
    });

  return Command.make("auth").pipe(
    Command.withDescription("Report or change the Providers' credentials"),
    Command.withSubcommands([
      Command.make("status", { provider: providerArgument }, ({ provider }) =>
        authStatus(provider),
      ).pipe(Command.withDescription("Report whether each Provider's credential is ready")),
      Command.make("login", { provider: providerArgument, method }, ({ provider, method }) =>
        signIn(provider, method),
      ).pipe(
        Command.withDescription(
          "Sign in to a Provider; on a terminal, without one, pick from a list",
        ),
      ),
      Command.make("logout", { provider: providerArgument, method }, ({ provider, method }) =>
        signOut(provider, method),
      ).pipe(
        Command.withDescription(
          "Sign out of a Provider; on a terminal, without one, pick from a list",
        ),
      ),
    ]),
  );
};
