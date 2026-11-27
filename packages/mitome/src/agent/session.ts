import type { Effect, Scope } from "effect";
import type {
  SessionBusyError,
  SessionFencedError,
  SessionReleasedError,
  SessionSaveError,
  ToolRegistrationError,
  TranscriptError,
} from "../session/errors.js";
import type { TranscriptId } from "../session/ids.js";
import type { Session as KernelSession } from "../session/session.js";
import type { Turn } from "../session/turn.js";
import type * as Agent from "./agent.js";
import type { Result } from "./command.js";
import type {
  CommandFailedError,
  CommandNotFoundError,
  TranscriptSelectionError,
} from "./errors.js";
import type { AnyOptions } from "./internal.js";
import { agentSession } from "./run.js";

export type { Entry, Transcript, TurnSnapshot } from "../session/session.js";

/** A Session that runs one Agent; it lives until the Scope that allocated it closes. */
export interface Session<in Input, out A, out E, out R> extends Omit<
  KernelSession<SessionSaveError | SessionFencedError>,
  "run"
> {
  /** Runs the Agent's program for `input` as one Turn of this Session. */
  readonly run: (
    input: Input,
  ) => Effect.Effect<
    A,
    E | SessionBusyError | SessionReleasedError | SessionSaveError | SessionFencedError,
    R
  >;
  /** The Commands of the Agent's Extensions, in `use` order. */
  readonly commands: ReadonlyArray<{
    readonly name: string;
    readonly description: string;
    readonly extension: string;
  }>;
  /**
   * Runs the Command `name` with `input`, with what its Extension's setup holds and the services
   * the setup had. It never runs inside a Turn and never starts one, whether or not a Turn is
   * running: a `prompt` result is for the Host to act on. Closing the Session interrupts it.
   */
  readonly command: (
    name: string,
    input: string,
  ) => Effect.Effect<Result, CommandNotFoundError | CommandFailedError | SessionReleasedError>;
}

/** Which conversation a Session that runs an Agent keeps its History tree in. */
export interface SessionOptions {
  /**
   * A conversation from the `Transcripts` service in context: a new one under a scope (`create`,
   * the default, with the scope `""`), the latest written under a scope (`latest`), or one by id
   * (`open`). Without that service `create` keeps history in memory, and `latest` and `open` fail
   * with `TranscriptSelectionError`, as they do when it has no such conversation. Exactly one of
   * the three is named, so a spread default cannot silently win over the one asked for; a key
   * given as `undefined` counts as absent.
   */
  readonly transcript?:
    | { readonly create: string; readonly latest?: never; readonly open?: never }
    | { readonly latest: string; readonly create?: never; readonly open?: never }
    | { readonly open: TranscriptId; readonly create?: never; readonly latest?: never };
}

/**
 * What every Agent of a selection accepts: inferred in a parameter position, so the inputs
 * intersect. An `any` input counts as `unknown`, so that it cannot erase the others.
 */
type Accepted<Ag> = (
  Ag extends Agent.Variance<infer Input, infer _Result, infer _C>
    ? (input: 0 extends 1 & Input ? unknown : Input) => void
    : never
) extends (input: infer Input) => void
  ? Input
  : never;

/**
 * Allocates a fresh Session in the current Scope that runs `agent`'s program with the Agent's
 * limits, in the conversation `options` selects (see `SessionOptions`). Closing that Scope
 * rejects new Turns, interrupts and drains an active Turn (a commit under way still completes) and
 * then releases every live record. Each call is a new Session; Sessions opened on one Transcript
 * share only what it stores, and a stale one is fenced by its next commit. Its Extensions' setups
 * run one after another in `use` order, here, and their Tools are registered once; what the setups
 * acquired is released with the Scope after the Session. A setup's failure fails this, releasing
 * what earlier ones acquired; a malformed record or a clash it causes is a defect. What the
 * setups, policies and Commands need is required here; what the program needs, such as the Model,
 * stays a requirement of `run`.
 */
export function make<Ag extends Agent.Any>(
  agent: Ag,
  options?: SessionOptions,
): Effect.Effect<
  Session<
    Accepted<Ag>,
    Agent.Result<Ag>,
    Agent.Error<Ag>,
    Exclude<Agent.Services<Ag>, Turn | Scope.Scope>
  >,
  Agent.SetupError<Ag> | ToolRegistrationError | TranscriptError | TranscriptSelectionError,
  Scope.Scope | Agent.SetupServices<Ag>
>;
export function make(
  value: AnyOptions,
  options?: SessionOptions,
): Effect.Effect<Session<never, unknown, unknown, unknown>, unknown, unknown> {
  return agentSession(value, options);
}
