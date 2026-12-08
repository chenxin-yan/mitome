import { TranscriptId } from "@mitome/core";
import type { Agent, Mitome, Provider } from "@mitome/core";
import { Console, Effect, Option, Predicate, Schema, Stdio, Stream } from "effect";
import type { Scope } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";
import { signInCommand } from "./auth.js";
import type { CommandLineHost } from "./cli.js";
import { describe, userError } from "./errors.js";

/** The largest delay a platform timer accepts. */
const maxGrace = 2_147_483_647;

/** Parses a positive `--grace` duration written as `<n>ms` or `<n>s`, in milliseconds. */
const parseGrace = (value: string): number => {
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
  if (Option.isSome(input)) {
    return input.value;
  }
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
    Schema.is(CliError.UserError)(cause) ? cause : userError(`${prefix}${describe(cause)}`, cause),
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

/**
 * What `run` uses of a Configuration made by `Mitome.make`, with the types it was made with: its
 * Providers and Model, to name the sign-in a missing credential needs, its text mapping and its
 * acquisition.
 */
export interface RunConfiguration<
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
  readonly providers?: ReadonlyArray<Provider.Any>;
  readonly model?: string;
  readonly text: Agent.TextMapping<Input, A, EParse, RParse, ERender, RRender>;
  readonly acquire: (
    options?: Mitome.AcquireOptions,
  ) => Effect.Effect<Mitome.Instance<Input, A, E, ROut, ES>, EA, Scope.Scope>;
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

/**
 * The Host that runs the Configuration's Agent once for one input and prints the result, mounted
 * on the command line under the name `cli` gives it.
 */
export const run = <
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
  configuration: RunConfiguration<Input, A, E, ROut, ES, EA, EParse, RParse, ERender, RRender>,
): CommandLineHost => {
  const declared = configuration.providers ?? [];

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
   * directory the command started in, or in the one `--continue` selects.
   */
  const openSession = (
    instance: Mitome.Instance<Input, A, E, ROut, ES>,
    selection: ExecutionOptions,
    here: string,
  ) => {
    const id = Option.getOrUndefined(selection.continue);
    return instance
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
  };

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
        const session = yield* openSession(instance, selection, here);
        // Only what was continued: a new conversation would add a line to every run's stderr.
        if (Option.isSome(selection.continue)) {
          yield* Console.error(`Continued conversation ${session.transcript}.`);
        }
        const result = yield* session
          .run(input)
          .pipe(Effect.mapError(withSignIn(selection)), failingWith("The Agent failed: "));
        yield* writeResult(yield* render(instance, result));
      }),
    );

  return (name) =>
    Command.make(
      name,
      {
        ...executionFlags,
        input: Argument.String("input").pipe(
          Argument.withDescription("Input text; without it, non-terminal standard input is read"),
          Argument.optional,
        ),
      },
      runOnce,
    ).pipe(Command.withDescription("Run the Agent once for one input"));
};
