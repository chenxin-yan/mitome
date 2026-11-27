import { Effect } from "effect";
import type { Scope } from "effect";
import type { Tool, Toolkit } from "effect/ai";
import type { ToolDecision } from "../session/gate.js";
import type { Turn } from "../session/turn.js";
import type * as Command from "./command.js";
import { checkParts, ExtensionTypeId } from "./internal.js";
import type { AnyParts, NoTurn, ToolsAndHandlers } from "./internal.js";

/**
 * Any Tool Call of the Agent, as an Extension policy sees it. The Tool may belong to another
 * Extension, so its parameters are not typed.
 */
export interface ToolCall {
  readonly toolCallId: string;
  readonly name: string;
  readonly params: unknown;
}

/** What an Extension adds, with the type of its Command list kept as given. */
type Given<Tools extends Record<string, Tool.Any>, R, Commands> = {
  /** Appended to the Agent's own Instructions in `use` order. */
  readonly instructions?: string;
  /** Sees every Tool Call of the Agent after the Agent's decision and can only tighten it. */
  readonly policy?: (call: ToolCall) => Effect.Effect<ToolDecision, never, R>;
  /** Commands a person can invoke, each name used once in the Agent. */
  readonly commands?: Commands;
} & ToolsAndHandlers<Toolkit.Toolkit<Tools>, Toolkit.HandlersFrom<Tools>>;

/**
 * What an Extension adds to an Agent. `R` is what its policy and Commands need from outside; the
 * policy may also need the Turn and the Scope of the Step that runs it, and a Command the Scope
 * each of its calls is given.
 */
export type Parts<Tools extends Record<string, Tool.Any> = {}, R = never> = Given<
  Tools,
  R | StepServices,
  ReadonlyArray<Command.Command<unknown, R | Scope.Scope>>
>;

/**
 * A name and what it adds to an Agent, as plain data. `E` is how its setup can fail and `R` what
 * its setup, policy and Commands need from outside.
 */
export interface Extension<Tools extends Record<string, Tool.Any> = {}, E = never, R = never> {
  /** @internal */
  readonly [ExtensionTypeId]: typeof ExtensionTypeId;
  /** Unique within an Agent. */
  readonly name: string;
  /** The record, or the setup that returns it once per Session, in that Session's Scope. */
  readonly parts: Parts<Tools, R> | Effect.Effect<Parts<Tools, R>, E, R | Scope.Scope>;
}

/** What the Step a policy runs in supplies to it, so an Extension never needs it from outside. */
type StepServices = Turn | Scope.Scope;

/** Any Extension, whatever it adds. */
export interface Any {
  /** @internal */
  readonly [ExtensionTypeId]: typeof ExtensionTypeId;
  readonly name: string;
  readonly parts: AnyParts | Effect.Effect<AnyParts, unknown, unknown>;
}

/**
 * A setup's record that adds Tools. One named object type, not `Given`'s intersection: TypeScript
 * infers `Tools` from a record nested in another generic call (`Effect.gen`, `Effect.succeed`)
 * only through such a type, so a policy beside the Tools needs no annotation.
 */
type SetupWithTools<Tools extends Record<string, Tool.Any>, Handlers, R, Commands> = {
  readonly instructions?: string;
  readonly policy?: (call: ToolCall) => Effect.Effect<ToolDecision, never, R>;
  readonly commands?: Commands;
  readonly tools: Toolkit.Toolkit<Tools>;
  readonly handlers: Handlers;
};

/** A setup's record that adds no Tools, as one named object type for the same reason. */
type SetupWithoutTools<R, Commands> = {
  readonly instructions?: string;
  readonly policy?: (call: ToolCall) => Effect.Effect<ToolDecision, never, R>;
  readonly commands?: Commands;
  readonly tools?: never;
  readonly handlers?: never;
};

/**
 * Nothing when `Handlers` binds every Tool; otherwise a field naming what is expected. `Handlers`
 * is inferred apart from `Tools` so that a handler map written without `toolkit.of` is refused
 * instead of having its parameters typed `any`.
 */
type ValidHandlers<Tools extends Record<string, Tool.Any>, Handlers> =
  Handlers extends Toolkit.HandlersFrom<Tools>
    ? unknown
    : { readonly "~mitome/handlers": Toolkit.HandlersFrom<Tools> };

// Inferred from `parts` alone: where an Extension is expected, such as in `use`, any would do.
type Made<
  Tools extends Record<string, Tool.Any>,
  RP,
  Commands extends ReadonlyArray<Command.Any>,
  E,
  RS,
> = NoInfer<
  Extension<
    Tools,
    E,
    | Exclude<RP, StepServices>
    | Exclude<Effect.Services<ReturnType<Commands[number]["run"]>>, Scope.Scope>
    | Exclude<RS, Scope.Scope>
  >
>;

/**
 * Describes an Extension: a name and what it adds, as a record or as an Effect that returns one.
 * A record is checked here and kept as given. An Effect is the Extension's setup: it runs
 * once each time a Session is made from an Agent using it, in that Session's Scope, so what it
 * acquires lives until the Session closes; its record is checked then. The setup, its handlers,
 * policy and Commands never see the Approver or `Transcripts`.
 */
export function make<
  Tools extends Record<string, Tool.Any>,
  Handlers,
  RP = never,
  Commands extends ReadonlyArray<Command.Any> = readonly [],
  E = never,
  RS = never,
>(
  name: string,
  parts: Effect.Effect<SetupWithTools<Tools, Handlers, RP, Commands>, E, RS> &
    ValidHandlers<NoInfer<Tools>, NoInfer<Handlers>> &
    NoTurn<RS, "A setup">,
): Made<Tools, RP, Commands, E, RS>;
export function make<
  RP = never,
  Commands extends ReadonlyArray<Command.Any> = readonly [],
  E = never,
  RS = never,
>(
  name: string,
  parts: Effect.Effect<SetupWithoutTools<RP, Commands>, E, RS> & NoTurn<RS, "A setup">,
): Made<{}, RP, Commands, E, RS>;
export function make<
  Tools extends Record<string, Tool.Any> = {},
  RP = never,
  Commands extends ReadonlyArray<Command.Any> = readonly [],
  E = never,
  RS = never,
>(
  name: string,
  parts: (Given<Tools, RP, Commands> | Effect.Effect<Given<Tools, RP, Commands>, E, RS>) &
    NoTurn<RS, "A setup">,
): Made<Tools, RP, Commands, E, RS>;
export function make(
  name: string,
  parts: AnyParts | Effect.Effect<AnyParts, unknown, unknown>,
): Any {
  if (name.length === 0) {
    throw new TypeError("Extension name must be a non-empty string");
  }
  if (!Effect.isEffect(parts)) {
    checkParts(name, parts);
  }
  return { [ExtensionTypeId]: ExtensionTypeId, name, parts };
}
