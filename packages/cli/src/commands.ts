import {
  Interaction,
  InteractionError,
  type Mitome,
  Provider,
  TranscriptId,
  Transcripts,
} from "@mitome/core";
import type { Agent } from "@mitome/core";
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
import { Argument, CliError, Command, Flag, Prompt } from "effect/cli";
import cliPackage from "../package.json" with { type: "json" };
import { describe, runtimeError, userError } from "./errors.js";
import { shell, shellCommand, shellQuote } from "./shell.js";
// makeApprovals allocates the terminal Host's own channel; it needs no service to provide.
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports
import { makeApprovals } from "./terminal/approvals.js";
import { clashing, conversations } from "./terminal/conversations.js";
import { terminalKeys } from "./terminal/keys.js";
import type { TerminalOptions } from "./terminal/options.js";

/** The largest delay a platform timer accepts. */
const maxGrace = 2_147_483_647;

/** Parses a positive `--grace` duration written as `<n>ms` or `<n>s`, in milliseconds. */
export const parseGrace = (value: string): number => {
  const match = /^(\d+(?:\.\d+)?)(ms|s)$/.exec(value);
  const milliseconds =
    match === null ? Number.NaN : Number(match[1]) * (match[2] === "s" ? 1000 : 1);
  if (!(milliseconds > 0 && milliseconds <= maxGrace)) {
    throw new RangeError(
      `Invalid grace "${value}": expected a positive duration such as 500ms or 5s, at most ${maxGrace}ms`,
    );
  }
  return milliseconds;
};

/**
 * Best-effort bound on shutdown, owned by the standalone CLI. A wall-clock timer starts on the
 * first SIGINT or SIGTERM, before the runtime begins interrupting, or through `start` once the
 * command's own work ends and its cleanup begins. If cleanup is still running when it fires, the
 * process exits nonzero without claiming cleanup finished. Settled cleanup removes the listeners
 * and the timer. A blocked event loop needs an external supervisor.
 */
const graceDeadline = (grace: number) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const start = () => {
        timer ??= setTimeout(() => {
          process.stderr.write(
            `mitome: shutdown did not finish within its ${grace}ms grace; exiting before cleanup completed\n`,
          );
          process.exit(1);
        }, grace);
      };
      process.prependListener("SIGINT", start);
      process.prependListener("SIGTERM", start);
      return { start, clear: () => clearTimeout(timer) };
    }),
    ({ start, clear }) =>
      Effect.sync(() => {
        process.off("SIGINT", start);
        process.off("SIGTERM", start);
        clear();
      }),
  );

/** One positional argument wins; otherwise all of non-terminal stdin is one input. */
const readInput = Effect.fnUntraced(function* (input: Option.Option<string>) {
  if (Option.isSome(input)) return input.value;
  const stdio = yield* Stdio.Stdio;
  if (yield* stdio.stdinIsTerminal) {
    return yield* userError("Provide input as an argument or on standard input.");
  }
  return yield* stdio.stdin.pipe(
    Stream.decodeText(),
    Stream.mkString,
    Effect.mapError((cause) => userError(`Could not read standard input: ${describe(cause)}`)),
  );
});

/** Writes the rendered result exactly, ending it with one newline unless it is empty or has one. */
const writeResult = Effect.fnUntraced(function* (text: string) {
  const stdio = yield* Stdio.Stdio;
  const output = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  yield* Stream.make(output).pipe(
    Stream.run(stdio.stdout()),
    Effect.mapError((cause) => userError(`Could not write the result: ${describe(cause)}`)),
  );
});

const failingWith = (prefix: string) =>
  Effect.mapError((cause: unknown) =>
    cause instanceof CliError.UserError ? cause : userError(`${prefix}${describe(cause)}`, cause),
  );

/**
 * Runs `work` with the standalone grace: its shutdown is bounded once the work ends however it
 * ends, and from the first SIGINT or SIGTERM. `work` passes `onShutdown` to `acquire`.
 */
const withGrace = Effect.fnUntraced(function* <A, E, R>(
  grace: number,
  work: (onShutdown: Effect.Effect<void>) => Effect.Effect<A, E, R>,
) {
  const deadline = yield* graceDeadline(grace);
  // The command's work ends here, however it ends; the Scope's cleanup then runs bounded.
  const startDeadline = Effect.sync(deadline.start);
  return yield* work(startDeadline).pipe(Effect.onExit(() => startDeadline));
}, Effect.scoped);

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

/**
 * What the terminal uses of a Configuration made by `Mitome.make`, with the types it was made
 * with: its Providers, Model, text mapping, acquisition and its Providers' credentials.
 */
export interface TerminalConfiguration<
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
> {
  readonly providers?: Providers;
  readonly model?: string;
  readonly text: Agent.TextMapping<Input, A, EParse, RParse, ERender, RRender>;
  readonly acquire: (
    options?: Mitome.AcquireOptions,
  ) => Effect.Effect<Mitome.Instance<Input, A, E, ROut, ES>, EA, Scope.Scope>;
  readonly credentials: Effect.Effect<ReadonlyArray<Mitome.ProviderCredential>>;
  readonly signIn: Mitome.Configuration<unknown, Providers, unknown>["signIn"];
  readonly signOut: Mitome.Configuration<unknown, Providers, unknown>["signOut"];
}

/**
 * What every executing command selects: the Model, the shutdown grace and the conversation to
 * continue.
 */
interface ExecutionOptions {
  readonly provider: Option.Option<string>;
  readonly model: Option.Option<string>;
  readonly grace: number;
  /** `--continue`: `""` for the conversation most recently written here, otherwise an id. */
  readonly continue: Option.Option<string>;
}

const provider = Flag.String("provider").pipe(
  Flag.withDescription("Provider id to select"),
  Flag.optional,
);
const model = Flag.String("model").pipe(
  Flag.withDescription("Qualified Model id (provider/model); never falls back"),
  Flag.optional,
);
const resume = Flag.String("continue").pipe(
  Flag.withOptionalValue(""),
  Flag.withMetavar("id"),
  Flag.withDescription(
    "Continue the conversation most recently written in this directory, or with =<id> the one with that id",
  ),
  Flag.optional,
);
const grace = Flag.String("grace").pipe(
  Flag.mapTryCatch(parseGrace, describe),
  Flag.withDefault(5000),
  Flag.withDescription("How long shutdown may take once it begins, as <n>ms or <n>s"),
);
const executionFlags = { provider, model, grace, continue: resume };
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
const signInCommand = (id: string) => `${startedAs} auth login ${id}`;

/**
 * The terminal's command line for one Configuration: with no subcommand the terminal itself;
 * `run`, `providers` and `auth status|login|logout`. It reads its arguments from `args` and needs
 * the platform's services; `terminal` runs it as a program.
 */
export const terminalCli = <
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
) => {
  const declared: ReadonlyArray<Providers[number]> = configuration.providers ?? [];

  /**
   * A failure for want of a credential, with the command that signs in to the selected Provider
   * added when it has a method to sign in by; the Provider's own message cannot name it, since it
   * does not know its Host.
   */
  const withSignIn = (selection: ExecutionOptions) => (cause: unknown) => {
    const selected = Option.getOrElse(
      selection.provider,
      () => (Option.getOrUndefined(selection.model) ?? configuration.model)?.split("/")[0],
    );
    const id = declared.find(
      (provider) => provider.id === selected && provider.methods.length > 0,
    )?.id;
    // A Model's authentication failure is told by its reason, without the module and method
    // that the AiError's own message starts with.
    const fact = Predicate.isTagged(cause, "MissingCredentialError")
      ? describe(cause)
      : Predicate.isTagged(cause, "AiError") &&
          Predicate.hasProperty(cause, "reason") &&
          Predicate.isTagged(cause.reason, "AuthenticationError")
        ? describe(cause.reason)
        : undefined;
    return id === undefined || fact === undefined
      ? cause
      : new Error(`${fact.replace(/\.?$/, ".")} Run: ${signInCommand(id)}`, { cause });
  };

  /** Acquires the Configuration once, with the Model the options select. */
  const acquire = (selection: ExecutionOptions, onShutdown: Effect.Effect<void>) =>
    configuration
      .acquire({
        provider: Option.getOrUndefined(selection.provider),
        model: Option.getOrUndefined(selection.model),
        // Also bounds the unwind of a failed startup, which runs before acquire returns.
        onShutdown,
      })
      .pipe(
        Effect.mapError(withSignIn(selection)),
        failingWith("Could not start the Configuration: "),
      );

  /**
   * Allocates the one Session the command keeps, in a new conversation under `here`, the
   * directory the command started in, or in the one `--continue` selects. `conversation` names it
   * for a person when the Configuration keeps history, saying what was continued.
   */
  const openSession = Effect.fnUntraced(function* (
    instance: Mitome.Instance<Input, A, E, ROut, ES>,
    selection: ExecutionOptions,
    here: string,
  ) {
    const id = Option.getOrUndefined(selection.continue);
    const session = yield* instance
      .session({
        transcript:
          id === undefined
            ? { create: here }
            : id === ""
              ? { latest: here }
              : { open: TranscriptId.make(id) },
      })
      .pipe(
        Effect.mapError((cause) =>
          !Predicate.isTagged(cause, "TranscriptSelectionError")
            ? cause
            : Predicate.hasProperty(cause, "reason") && cause.reason === "no-store"
              ? userError(
                  [
                    "This Configuration keeps no history, so there is no conversation to continue. To keep it, add @mitome/transcripts to the Configuration's dependencies and these two lines to its config.ts:",
                    '  import { jsonlTranscripts } from "@mitome/transcripts/jsonl";',
                    "  provide: jsonlTranscripts(),  // in Mitome.make({ ... })",
                  ].join("\n"),
                )
              : userError(
                  id === ""
                    ? `There is no conversation to continue in ${here}.`
                    : `There is no conversation "${id}" to continue.`,
                ),
        ),
        failingWith(""),
      );
    if (id === undefined) {
      const kept = yield* instance
        .provide(Effect.map(Transcripts, Predicate.isNotUndefined))
        .pipe(failingWith(""));
      return { session, conversation: kept ? `Conversation ${session.transcript}.` : undefined };
    }
    return { session, conversation: `Continued conversation ${session.transcript}.` };
  });

  const render = (instance: Mitome.Instance<Input, A, E, ROut, ES>, result: A) =>
    instance
      .provide(configuration.text.render(result))
      .pipe(failingWith("The Turn succeeded, but its result could not be rendered: "));

  /**
   * One-shot execution: read input, acquire, parse, allocate one fresh Session, run one Turn,
   * render, then close the Session and shut down within the grace. Input the Configuration rejects
   * starts no conversation. A render failure after the Turn committed is reported and never reruns
   * the Turn. No Approver is provided: nobody is present, so a Tool Call that needs Approval is
   * denied, the Model is told, and the Turn continues.
   */
  const runOnce = (selection: ExecutionOptions & { readonly input: Option.Option<string> }) =>
    withGrace(selection.grace, (onShutdown) =>
      Effect.gen(function* () {
        const here = process.cwd();
        const text = yield* readInput(selection.input);
        const instance = yield* acquire(selection, onShutdown);
        const input = yield* instance
          .provide(configuration.text.parse(text))
          .pipe(failingWith("Could not parse the input: "));
        const { session, conversation } = yield* openSession(instance, selection, here);
        // Only what was continued: a new conversation would add a line to every run's stderr.
        if (Option.isSome(selection.continue) && conversation !== undefined) {
          yield* Console.error(conversation);
        }
        const result = yield* session
          .run(input)
          .pipe(Effect.mapError(withSignIn(selection)), failingWith("The Agent failed: "));
        yield* writeResult(yield* render(instance, result));
      }),
    );

  /**
   * Interactive execution over one acquired Configuration and one retained Session at a time,
   * until the user closes the terminal. It needs a terminal on stdin and stdout and keys it can
   * bind, both checked before anything is acquired; OpenTUI is imported only then. When no
   * Extension names a Command the terminal names itself, `/new` closes the Session and opens
   * another in a new conversation. The terminal answers each Turn's Approvals. It is restored
   * before shutdown begins, and closing exits like SIGINT, with shutdown bounded by the grace.
   */
  const openTerminal = (selection: ExecutionOptions) =>
    withGrace(selection.grace, (onShutdown) =>
      Effect.gen(function* () {
        const stdio = yield* Stdio.Stdio;
        if (!(yield* stdio.stdinIsTerminal) || !(yield* stdio.stdoutIsTerminal)) {
          return yield* userError(
            "The terminal needs a terminal on standard input and output; use run otherwise.",
          );
        }
        const keys = yield* terminalKeys(options);
        const here = process.cwd();
        const instance = yield* acquire(selection, onShutdown);
        const first = yield* openSession(instance, selection, here);
        const clash = clashing(first.session.commands);
        if (clash !== undefined) {
          return yield* userError(
            `${clash}; the terminal does not open while the Agent uses that Extension.`,
          );
        }
        const sessions = conversations(
          first,
          openSession(instance, { ...selection, continue: Option.none() }, here),
        );
        const approvals = yield* makeApprovals;
        const { runTerminal } = yield* Effect.promise(() => import("./terminal/terminal.js"));
        yield* runTerminal({
          parseInput: (text) => instance.provide(configuration.text.parse(text)),
          run: (input) =>
            Effect.suspend(() =>
              approvals.provideApprover(sessions.current().session.run(input)),
            ).pipe(Effect.mapError(withSignIn(selection))),
          renderResult: (result) => instance.provide(configuration.text.render(result)),
          history: Effect.suspend(() => sessions.current().session.history),
          turns: Effect.suspend(() => sessions.current().session.turns),
          approvals,
          current: sessions.current,
          keys,
          command: (name, input) =>
            Effect.suspend(() => sessions.current().session.command(name, input)),
          newConversation: sessions.newConversation,
        }).pipe(
          failingWith("The terminal failed: "),
          // However it closed, a signal included, the terminal is restored by now and no longer
          // shows the id, and the Session is still open. An empty conversation has nothing to
          // continue.
          Effect.ensuring(
            Effect.suspend(() => sessions.current().session.position).pipe(
              Effect.flatMap((position) =>
                sessions.current().conversation === undefined || position === undefined
                  ? Effect.void
                  : Console.error(
                      `Conversation ${sessions.current().session.transcript} is kept; continue it with ${startedAs} ${shellQuote(`--continue=${sessions.current().session.transcript}`, shell)}`,
                    ),
              ),
              Effect.ignore,
            ),
          ),
        );
        // The user closed the terminal: end like SIGINT, exiting 130 once shutdown settles.
        return yield* Effect.interrupt;
      }),
    );

  /** Lists declared Providers and their catalog hints; nothing is acquired or authenticated. */
  const listProviders = Effect.gen(function* () {
    if (declared.length === 0) return yield* Console.log("No Providers declared.");
    const lines = declared.flatMap(({ id, modelIds, models }) => [
      id,
      ...[...new Set([...modelIds, ...Object.keys(models)])].map((modelId) => {
        const window = models[modelId]?.contextWindow;
        return `  ${id}/${modelId}${window === undefined ? "" : ` (context window ${window})`}`;
      }),
    ]);
    if (configuration.model !== undefined) lines.push(`default: ${configuration.model}`);
    lines.push("Catalogs are hints; any Provider-native Model id can be selected.");
    yield* Console.log(lines.join("\n"));
  });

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
      if (named !== undefined && found === undefined) return yield* unknownProvider(named);
      const wanted = Option.getOrUndefined(method);
      const offered = (provider: Provider.AnyProvider) =>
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

  const run = Command.make(
    "run",
    {
      ...executionFlags,
      input: Argument.String("input").pipe(
        Argument.withDescription("Input text; without it, non-terminal standard input is read"),
        Argument.optional,
      ),
    },
    runOnce,
  ).pipe(Command.withDescription("Run the Agent once for one input"));

  const providers = Command.make("providers", {}, () => listProviders).pipe(
    Command.withDescription("List the Configuration's Providers and Model hints"),
  );

  const auth = Command.make("auth").pipe(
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

  const command = Command.make("mitome", executionFlags, openTerminal).pipe(
    Command.withDescription(
      "Open the Agent in the terminal; subcommands run it once and manage its Providers' sign-ins",
    ),
    Command.withExamples([
      { command: "mitome", description: "With no subcommand, open the terminal" },
    ]),
    Command.withSubcommands([run, providers, auth]),
  );

  return Command.runWith(command, { version: cliPackage.version });
};
