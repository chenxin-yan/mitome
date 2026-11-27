import { Context, Schema, Struct } from "effect";
import type { Effect } from "effect";
import type { Prompt } from "effect/ai";
import type { SessionFencedError, SessionReleasedError, SessionSaveError } from "./errors.js";
import type { Session } from "./session.js";
import type { TurnControl, TurnControlId } from "./step.js";

/** Names one Turn within its Session while the Session lives. */
export const TurnId = Schema.NonEmptyString.pipe(Schema.brand("mitome/TurnId"));
export type TurnId = typeof TurnId.Type;

/**
 * The active Turn, supplied to the program `Session.run` invokes. Ordinary nested functions that
 * yield it share that same Turn and Session; running work in another Session is an explicit `run`
 * call there, which supplies that Session's Turn for its duration only.
 */
export class Turn extends Context.Service<
  Turn,
  {
    /** Live identity of this Turn; not a durable receipt or an authorization token. */
    readonly id: TurnId;
    /** The Session that owns this Turn, with every persistence error a Session can raise. */
    readonly session: Session<SessionSaveError | SessionFencedError>;
    /**
     * Adds Messages to this Turn's staged conversation. They commit as one Entry with the next
     * controlled Step that completes, or when the program succeeds, and are dropped if it fails
     * first. Staging through a Turn after it closed is a defect.
     */
    readonly stage: (...messages: ReadonlyArray<Prompt.Message>) => Effect.Effect<void>;
    /**
     * What this root Turn's controlled Steps have consumed. It stays readable after the Turn ends,
     * while its Session lives, and fails once the Session is released.
     */
    readonly usage: Effect.Effect<ExecutionUsage, SessionReleasedError>;
    /** @internal What a controlled Step uses; only `Session.make` can supply it. */
    readonly [TurnControlId]: TurnControl;
  }
>()("mitome/Turn") {}

// The only list of bounds. Exported for `ExecutionLimitError`, not from an entry point.
export const ExecutionLimitsSchema = Schema.Struct({
  /** Controlled Model generation calls, each reserved before its request whatever its outcome. */
  generations: Schema.optional(Schema.Natural),
  /** Local Tool handler dispatches, each reserved before the handler is entered. */
  dispatches: Schema.optional(Schema.Natural),
});
/**
 * Bounds on one root Turn's controlled work. A bound left out, or `undefined`, is no limit on that
 * count; one given is a non-negative safe integer.
 */
export type ExecutionLimits = typeof ExecutionLimitsSchema.Type;

/** The bounds given that are not whole numbers from zero up, which their type cannot say. */
export const invalidLimits = (limits: ExecutionLimits) =>
  Struct.keys(ExecutionLimitsSchema.fields).filter(
    (bound) => !Schema.is(ExecutionLimitsSchema.fields[bound])(limits[bound]),
  );

/** What one root Turn's controlled Steps have reserved: one count for each bound of `ExecutionLimits`. */
export type ExecutionUsage = { readonly [Bound in keyof ExecutionLimits]-?: number };
