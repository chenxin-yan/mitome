import { Effect, Predicate, Runtime, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { platformLayer } from "./platform.js";

/** A Provider's own CLI did not sign in or out; the message says why. */
export class SignInCommandError extends Schema.TaggedError<
  SignInCommandError,
  { readonly brand: unique symbol }
>()("SignInCommandError", { message: Schema.String }) {}

/** How long an interrupted command gets to stop by itself before it is killed. */
const stopGrace = "2 seconds";

/**
 * Runs a Provider's own CLI to sign in or out, with the terminal passed through so that its
 * browser flow and prompts work. A non-zero exit fails, carrying the command's exit status for the
 * Host to exit with; `missing` says what to install when it is not on PATH. Interruption stops the
 * command and waits for it to exit.
 */
export const runSignInCommand = (
  program: string,
  args: ReadonlyArray<string>,
  options: { readonly env?: Readonly<Record<string, string>>; readonly missing: string },
) =>
  Effect.gen(function* () {
    const command = [program, ...args].join(" ");
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const code = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner
          .spawn(
            ChildProcess.make(program, args, {
              stdin: "inherit",
              stdout: "inherit",
              stderr: "inherit",
              ...(options.env === undefined ? undefined : { env: options.env, extendEnv: true }),
              // As `spawn` starts it: in the terminal's process group, since a background group
              // that reads the terminal is stopped, and with its console shown.
              detached: false,
              windowsHide: false,
              // An interruption that lands before the handle exists reaches only the spawner's
              // own cleanup, which otherwise waits for the command without limit.
              forceKillAfter: stopGrace,
            }),
          )
          .pipe(
            Effect.mapError(
              (error) =>
                new SignInCommandError({
                  message: Predicate.isTagged(error.reason, "NotFound")
                    ? options.missing
                    : Predicate.isError(error.cause)
                      ? error.cause.message
                      : error.message,
                }),
            ),
          );
        return yield* child.exitCode.pipe(
          // Waiting reaps it, so a Host that exits right after interruption leaves nothing
          // behind; one that ignores SIGTERM is killed, so interruption always ends.
          Effect.onInterrupt(() =>
            child.kill().pipe(
              Effect.timeoutOrElse({
                duration: stopGrace,
                orElse: () => child.kill({ killSignal: "SIGKILL" }),
              }),
              Effect.ignore,
            ),
          ),
          Effect.mapError((error) => {
            // TODO: read the signal from the error once the spawner reports it as a field.
            // The spawner names the signal that stopped a process only in its message.
            const signal = /signal: '(\w+)'/.exec(String(error.cause))?.[1] ?? "a signal";
            return new SignInCommandError({ message: `${command} was stopped by ${signal}.` });
          }),
        );
      }),
    );
    if (code === 0) {
      return;
    }
    return yield* Object.assign(
      new SignInCommandError({ message: `${command} exited with status ${code}.` }),
      { [Runtime.errorExitCode]: code },
    );
  }).pipe(Effect.provide(platformLayer));
