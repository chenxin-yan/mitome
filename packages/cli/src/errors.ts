import { Formatter, Predicate } from "effect";
import type { PlatformError } from "effect";
import { CliError } from "effect/cli";

/** Why something failed, for a one-line diagnostic. */
export const describe = (cause: unknown): string =>
  // A Model's failure is told by its reason, without the module and method its own message
  // starts with.
  Predicate.isTagged(cause, "AiError") && Predicate.hasProperty(cause, "reason")
    ? describe(cause.reason)
    : cause instanceof Error
      ? cause.message
      : Predicate.isString(cause)
        ? cause
        : // Never throws, unlike String() on an object with no string form.
          Formatter.format(cause);

export const userError = (userMessage: string, cause?: unknown) =>
  new CliError.UserError({ cause, userMessage });

/** The runtime's own error under a `PlatformError`: diagnostics quote its message and code. */
export const runtimeError = (
  error: PlatformError.PlatformError | PlatformError.BadArgument,
  // oxlint-disable-next-line quality/no-unknown-returns -- the platform's underlying cause, which can be anything
): unknown => error.cause ?? error;
