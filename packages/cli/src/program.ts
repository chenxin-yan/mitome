import * as BunServices from "@effect/platform-bun/BunServices";
import { Cause, Effect, Layer, Logger, Runtime } from "effect";
import type { Scope } from "effect";
import { CliOutput } from "effect/cli";

const platform = Layer.merge(BunServices.layer, CliOutput.layer(CliOutput.defaultFormatter()));

/** What a command line run by `asProgram` is given: the platform's services and a Scope. */
export type ProgramServices = Layer.Success<typeof platform> | Scope.Scope;

/** The failure the process ends with once it was reported on stderr: its exit status. */
const reported = (cause: Cause.Cause<unknown>) =>
  Object.assign(new Error("reported on stderr"), {
    [Runtime.errorReported]: false,
    [Runtime.errorExitCode]: Runtime.getErrorExitCode(Cause.squash(cause)),
  });

/**
 * A command line as the process's program, for `BunRuntime.runMain`: it gets the platform's
 * services and the process's arguments, and stdout carries only what it writes there. Unreported
 * failures and every log go to stderr, so the runtime reports nothing again; it ends with the exit
 * status of what failed. A closing terminal's SIGHUP shuts it down as SIGTERM does.
 */
export const asProgram = <E>(
  run: (args: ReadonlyArray<string>) => Effect.Effect<void, E, ProgramServices>,
): Effect.Effect<void, Error> =>
  Effect.gen(function* () {
    // A closing terminal sends SIGHUP to its whole process group: shut down as on SIGTERM, within
    // the grace, instead of dying before cleanup.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const hangUp = () => void process.emit("SIGTERM");
        process.on("SIGHUP", hangUp);
        return hangUp;
      }),
      (hangUp) => Effect.sync(() => void process.off("SIGHUP", hangUp)),
    );
    yield* run(process.argv.slice(2));
  }).pipe(
    Effect.scoped,
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
        ? Effect.void
        : Effect.logError(cause),
    ),
    Effect.catchCause((cause): Effect.Effect<never, Error> =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(Cause.fromReasons(cause.reasons.filter(Cause.isInterruptReason)))
        : Effect.fail(reported(cause)),
    ),
    Effect.provide(platform),
    Effect.provideService(Logger.LogToStderr, true),
  );
