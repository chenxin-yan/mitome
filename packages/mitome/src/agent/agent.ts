import { identity } from "effect";
import type { Effect, Types } from "effect";
import type { ToolCallRequest, ToolDecision } from "../session/gate.js";
import type { loop, step } from "../session/step.js";
import type { ExecutionLimits } from "../session/turn.js";
import type { TextMappingError } from "./errors.js";
import type * as Extension from "./extension.js";
import { AgentTypeId, checkClashes, isSetup } from "./internal.js";
import type { AgentTools, AnyOptions } from "./internal.js";

/** How a text Host turns text into the Agent's input and its result back into text. */
export interface TextMapping<
  Input,
  A,
  EParse = never,
  RParse = never,
  ERender = EParse,
  RRender = RParse,
> {
  readonly parse: (text: string) => Effect.Effect<Input, EParse, RParse>;
  readonly render: (result: A) => Effect.Effect<string, ERender, RRender>;
}

/**
 * The standard `step` and `loop` with the Agent's merged Instructions, Tools, policy and
 * Extension policies already applied, so a custom program composes with `use`.
 */
export interface AgentSteps<Use extends ReadonlyArray<Extension.Any>, RPolicy> {
  readonly step: ReturnType<typeof step<AgentTools<Use[number]>, RPolicy>>;
  readonly loop: ReturnType<typeof loop<AgentTools<Use[number]>, RPolicy>>;
}

/** An Agent's program: one Turn's work for one input. */
type Program<Input, A, E, R, Use extends ReadonlyArray<Extension.Any>, RPolicy> = (
  input: Input,
  steps: AgentSteps<Use, RPolicy>,
) => Effect.Effect<A, E, R>;

/**
 * What an Agent's type says about it, by name: its program's input, result, error and services,
 * its Extensions, what its policy needs, and its text mapping's errors and services.
 */
export interface Config {
  readonly input: unknown;
  readonly result: unknown;
  readonly error: unknown;
  readonly services: unknown;
  readonly use: ReadonlyArray<Extension.Any>;
  readonly policyServices: unknown;
  readonly parseError: unknown;
  readonly parseServices: unknown;
  readonly renderError: unknown;
  readonly renderServices: unknown;
}

/**
 * `Agent.Agent` without an argument: text in, text out, needing nothing. An Agent without a
 * program is not one: its errors and requirements are the default loop's.
 */
export interface DefaultConfig {
  readonly input: string;
  readonly result: string;
  readonly error: never;
  readonly services: never;
  readonly use: readonly [];
  readonly policyServices: never;
  readonly parseError: never;
  readonly parseServices: never;
  readonly renderError: TextMappingError;
  readonly renderServices: never;
}

/**
 * What `Agent.make` accepts. Each facet is its own type parameter, so that `Agent.make` infers it
 * from its own field and types an un-annotated `policy` or `text.render` from the others.
 */
export interface AgentOptions<
  Input,
  A,
  E,
  R,
  Use extends ReadonlyArray<Extension.Any>,
  RPolicy,
  EParse,
  RParse,
  ERender,
  RRender,
> {
  /** Comes first in the merged Instructions, before each Extension's. */
  readonly instructions?: string;
  /** Extensions, in order. */
  readonly use?: Use;
  /**
   * Decides each Tool Call, replacing the Tool's own `needsApproval` flag as `StepOptions.policy`
   * does. Extension policies can then only tighten the decision. An `ask` is answered by the
   * Host's Approver, which Extensions and Tool handlers never see; the program is the author's own
   * code and may provide its own.
   */
  readonly policy?: (
    call: ToolCallRequest<AgentTools<Use[number]>>,
  ) => Effect.Effect<ToolDecision, never, RPolicy>;
  /** Bounds on each Turn; without them a Turn has no limit. */
  readonly limits?: ExecutionLimits;
  /**
   * The ordinary program run as one Turn per input. Without it the input is staged as a user
   * Message, `loop` runs and the final Step's text is the result.
   */
  readonly program?: Program<Input, A, E, R, Use, RPolicy>;
  /**
   * Required unless the program accepts any string and returns a string (the identity).
   *
   * Leave the callbacks' parameters un-annotated: they are typed from the program. Annotated
   * callbacks are refused (TS2769) beside a program whose `steps` parameter is un-annotated,
   * because TypeScript checks them against the default `string` input and result before it reads
   * such a program. To annotate them, annotate `steps` as well, naming the Agent's Extensions and
   * what its policy needs: `Agent.AgentSteps<readonly [], never>` for an Agent without Extensions,
   * `Agent.AgentSteps<readonly [typeof web], Rules>` for one that uses `web` and whose policy
   * needs `Rules`.
   */
  readonly text?: TextMapping<NoInfer<Input>, NoInfer<A>, EParse, RParse, ERender, RRender>;
}

/**
 * A text mapping is required unless the program accepts any string, not just some, and returns a
 * string: only then is the identity a mapping.
 */
type TextRequired<Input, A, Text> = [string, A] extends [Input, string]
  ? unknown
  : { readonly text: Text };

/** What the default program can fail with: the merged `loop`'s errors. */
type DefaultError<Use extends ReadonlyArray<Extension.Any>, RPolicy> = Effect.Error<
  AgentSteps<Use, RPolicy>["loop"]
>;

/** What the default program needs: the merged `loop`'s services, among them the Turn. */
type DefaultServices<Use extends ReadonlyArray<Extension.Any>, RPolicy> = Effect.Services<
  AgentSteps<Use, RPolicy>["loop"]
>;

/**
 * Where an Agent without a program types its absent `program`: the default's types, marked so that
 * an author's function is never taken for it and `Agent.make({ ...agent })` keeps the default. The
 * mark is a string key so that a consumer's declarations can name an Agent's inferred type.
 */
type DefaultProgram<Use extends ReadonlyArray<Extension.Any>, RPolicy> = Program<
  string,
  string,
  DefaultError<Use, RPolicy>,
  DefaultServices<Use, RPolicy>,
  Use,
  RPolicy
> & { readonly "~mitome/DefaultProgram": never };

/**
 * What an Agent's type carries, each facet with its own variance. What is consumed is
 * contravariant: `Input` is what the program takes and `Result` what the text mapping's renderer
 * takes, so an Agent stands in for one that accepts less. The record is produced, so an Agent
 * stands in for one that may fail with, need or return more; its input is what the text mapping's
 * parser produces. An Agent extends it after the options, so that a mismatched `program` or `text`
 * is reported first and keeps Effect's diagnostic naming a missing service.
 */
export interface Variance<in Input, in Result, out C extends Config> {
  /** @internal */
  readonly [AgentTypeId]: {
    readonly _Input: Types.Contravariant<Input>;
    readonly _Result: Types.Contravariant<Result>;
    readonly _Config: Types.Covariant<C>;
  };
}

/**
 * An Agent described as plain data: what it is told, which Extensions it uses, how it decides
 * Tool Calls, its program and its text mapping. It knows nothing about where it runs. Without a
 * text mapping a Host uses the identity, whose renderer fails with `TextMappingError` on a result
 * that is not a string.
 */
export interface Agent<C extends Config = DefaultConfig>
  extends
    AgentOptions<
      C["input"],
      C["result"],
      C["error"],
      C["services"],
      C["use"],
      C["policyServices"],
      C["parseError"],
      C["parseServices"],
      C["renderError"],
      C["renderServices"]
    >,
    Variance<C["input"], C["result"], C> {}

/**
 * Any Agent: the type every Agent is assignable to, and so the bound of a type parameter standing
 * for one. Nothing is known to be accepted by its program, policy or renderer, and what they
 * return, fail with and need is `unknown`, which a user of the erased type must narrow.
 */
export interface Any extends Variance<never, never, Config> {
  readonly instructions?: string;
  readonly use?: ReadonlyArray<Extension.Any>;
  readonly policy?: (call: never) => Effect.Effect<ToolDecision, never, unknown>;
  readonly limits?: ExecutionLimits;
  readonly program?: (input: never, steps: never) => Effect.Effect<unknown, unknown, unknown>;
  readonly text?: TextMapping<unknown, never, unknown, unknown, unknown, unknown>;
}

/** An Agent's record; of an erased Agent, the input nothing is known to be. */
export type ConfigOf<Ag> =
  Ag extends Variance<infer Input, infer _Result, infer C>
    ? { readonly [Key in keyof C]: Key extends "input" ? Input : C[Key] }
    : never;

/** What an Agent's program takes. */
export type Input<Ag> = ConfigOf<Ag>["input"];

/** What an Agent's program returns. */
export type Result<Ag> = ConfigOf<Ag>["result"];

/** What an Agent's program can fail with. */
export type Error<Ag> = ConfigOf<Ag>["error"];

/** What an Agent's program needs. */
export type Services<Ag> = ConfigOf<Ag>["services"];

/** An Agent's Extensions, in order. */
export type Use<Ag> = ConfigOf<Ag>["use"];

/**
 * What the setups of an Agent's Extensions can fail with; an erased Extension's, anything. This
 * and `SetupServices` are each one conditional type of their own: a declaration names the
 * innermost alias, so one written with a helper type would name the helper, by its file's path.
 */
export type SetupError<Ag> = Use<Ag>[number] extends infer Ext
  ? Ext extends Extension.Extension<infer _Tools, infer E, infer _R>
    ? E
    : Ext extends Extension.Any
      ? unknown
      : never
  : never;

/**
 * What the Extensions of an Agent need from outside them for their setups, policies and Commands;
 * an erased Extension's, anything.
 */
export type SetupServices<Ag> = Use<Ag>[number] extends infer Ext
  ? Ext extends Extension.Extension<infer _Tools, infer _E, infer R>
    ? R
    : Ext extends Extension.Any
      ? unknown
      : never
  : never;

/** What an Agent's policy needs. */
export type PolicyServices<Ag> = ConfigOf<Ag>["policyServices"];

/** What an Agent's `text.parse` can fail with. */
export type ParseError<Ag> = ConfigOf<Ag>["parseError"];

/** What an Agent's `text.parse` needs. */
export type ParseServices<Ag> = ConfigOf<Ag>["parseServices"];

/** What an Agent's `text.render` can fail with. */
export type RenderError<Ag> = ConfigOf<Ag>["renderError"];

/** What an Agent's `text.render` needs. */
export type RenderServices<Ag> = ConfigOf<Ag>["renderServices"];

/**
 * The text mapping a Host uses for an Agent: its own, or the identity. Of an erased Agent, the
 * parser produces anything and the renderer is known to accept nothing.
 */
export type Text<Ag> =
  Ag extends Variance<infer _Input, infer Result, infer C>
    ? TextMapping<
        C["input"],
        Result,
        C["parseError"],
        C["parseServices"],
        C["renderError"],
        C["renderServices"]
      >
    : never;

/**
 * Describes an Agent: its fields as given; nothing is built, registered or read until the Agent
 * runs. Throws when two Extensions share a name, or when two given as records define a Tool or a
 * Command of one name; a clash that involves a setup's record, and limits that are not
 * non-negative integers, fail `Session.make` instead.
 *
 * Override an Agent's `instructions` or `limits` with `Agent.make({ ...agent, instructions })`.
 * The Extensions type the program's `steps` and the policy's calls, so Agents that differ in their
 * Extensions or program are made from a shared options record, calling `Agent.make` for each. An
 * Agent is what `Agent.make` returned; a copy made by spreading one is not an Agent, and its type
 * says nothing about fields changed in the copy.
 *
 * With a program, the Agent's types are the program's; without one, the input and result are
 * `string` and the errors and requirements are those of the merged `loop` the default runs.
 */
export function make<
  const Use extends ReadonlyArray<Extension.Any> = readonly [],
  RPolicy = never,
  EParse = never,
  RParse = never,
  ERender = TextMappingError,
  RRender = never,
>(
  options: AgentOptions<
    string,
    string,
    DefaultError<Use, RPolicy>,
    DefaultServices<Use, RPolicy>,
    Use,
    RPolicy,
    EParse,
    RParse,
    ERender,
    RRender
  > & { readonly program?: DefaultProgram<Use, RPolicy> },
): Agent<{
  readonly input: string;
  readonly result: string;
  readonly error: DefaultError<Use, RPolicy>;
  readonly services: DefaultServices<Use, RPolicy>;
  readonly use: Use;
  readonly policyServices: RPolicy;
  readonly parseError: EParse;
  readonly parseServices: RParse;
  readonly renderError: ERender;
  readonly renderServices: RRender;
}> & { readonly program?: DefaultProgram<Use, RPolicy> };
export function make<
  const Use extends ReadonlyArray<Extension.Any> = readonly [],
  RPolicy = never,
  Input = string,
  A = string,
  E = never,
  R = never,
  EParse = never,
  RParse = never,
  ERender = TextMappingError,
  RRender = never,
>(
  options: AgentOptions<Input, A, E, R, Use, RPolicy, EParse, RParse, ERender, RRender> & {
    readonly program: Program<Input, A, E, R, Use, RPolicy>;
  } & TextRequired<Input, A, unknown>,
): Agent<{
  readonly input: Input;
  readonly result: A;
  readonly error: E;
  readonly services: R;
  readonly use: Use;
  readonly policyServices: RPolicy;
  readonly parseError: EParse;
  readonly parseServices: RParse;
  readonly renderError: ERender;
  readonly renderServices: RRender;
}> & {
  readonly program: Program<Input, A, E, R, Use, RPolicy>;
} & TextRequired<Input, A, TextMapping<Input, A, EParse, RParse, ERender, RRender>>;
export function make(options: AnyOptions): Any {
  // Each field read by name, so one a class provides, such as its `program`, is kept.
  const { instructions, use, policy, limits, program, text } = options;
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- `AnyOptions` erases its Extensions to `any`; every overload types them
  const extensions: ReadonlyArray<Extension.Any> = use ?? [];
  const names = new Set<string>();
  for (const { name } of extensions) {
    if (names.has(name)) {
      throw new TypeError(`Two Extensions are named "${name}"`);
    }
    names.add(name);
  }
  // What a setup adds is checked when a Session runs it.
  checkClashes(extensions.flatMap(({ name, parts }) => (isSetup(parts) ? [] : [{ name, parts }])));
  return {
    [AgentTypeId]: { _Input: identity, _Result: identity, _Config: identity },
    ...(instructions === undefined ? undefined : { instructions }),
    ...(use === undefined ? undefined : { use: extensions }),
    ...(policy === undefined ? undefined : { policy }),
    ...(limits === undefined ? undefined : { limits }),
    ...(program === undefined ? undefined : { program }),
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- `AnyOptions` erases the text mapping's input and result to `any`; every overload types them
    ...(text === undefined ? undefined : { text }),
  };
}
