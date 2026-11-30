import { Effect, Schema } from "effect";
import type { Toolkit } from "effect/ai";
import type { ToolDecision } from "../session/gate.js";
import type { Turn } from "../session/turn.js";
import type * as Agent from "./agent.js";
import type * as Command from "./command.js";
import type * as Extension from "./extension.js";
import type { ToolCall } from "./extension.js";

// Module-private keys that make an Agent, an Extension and a Command nominal types: only the
// constructors of this package can write them.
export const ExtensionTypeId: unique symbol = Symbol("mitome/Extension");
export const AgentTypeId: unique symbol = Symbol("mitome/Agent");
export const CommandTypeId: unique symbol = Symbol("mitome/Command");

/** A Provider id: not empty and without `/`, so that it can open a Qualified Model id. */
const ProviderIdSchema = Schema.String.check(Schema.isPattern(/^[^/]+$/));

/**
 * The runtime twin of the `QualifiedModelId` type: splits at the first `/`, leaving later `/`
 * characters in the Provider-native Model id.
 */
export const QualifiedModelIdSchema = Schema.TemplateLiteralParser([
  ProviderIdSchema,
  "/",
  Schema.NonEmptyString,
]);

/** Tools with their handlers, or neither. */
export type ToolsAndHandlers<Tools extends Toolkit.Any, Handlers> =
  | {
      /** Tools this Extension adds. */
      readonly tools: Tools;
      /** A handler for each of `tools`, a plain map (`toolkit.of`). */
      readonly handlers: Handlers;
    }
  | { readonly tools?: never; readonly handlers?: never };

/** What any Extension adds, as a Session reads it. */
export type AnyParts = {
  readonly instructions?: string;
  readonly policy?: (call: ToolCall) => Effect.Effect<ToolDecision, never, unknown>;
  readonly commands?: ReadonlyArray<Command.Any>;
  // Inspected and registered, never called here, so any handler signature fits.
} & ToolsAndHandlers<
  Toolkit.Any,
  Readonly<Record<string, (...args: never) => Effect.Effect<unknown, unknown, unknown>>>
>;

/**
 * Nothing when `R` does not require the Turn; otherwise a field whose type says why, so that code
 * that never runs in a Turn, a setup or a Command, cannot require one.
 */
export type NoTurn<R, Where extends string> = [Extract<R, Turn>] extends [never]
  ? unknown
  : {
      readonly "~mitome/turn": `${Where} never runs in a Turn: look it up with Effect.serviceOption(Turn)`;
    };

/** Whether an Extension adds what its setup returns, rather than a record. */
export const isSetup = (
  parts: Extension.Any["parts"],
): parts is Effect.Effect<AnyParts, unknown, unknown> => Effect.isEffect(parts);

/**
 * What any Agent holds, as a Session reads it: `any` where a type is an argument of the program,
 * the policy or the text mapping, or shapes the `steps` the program is given, so that each can be
 * called; `unknown` where it is only an Effect's error or requirements.
 */
export type AnyOptions = Agent.AgentOptions<
  // oxlint-disable-next-line typescript/no-explicit-any -- the program's input, an argument of the program
  any,
  // oxlint-disable-next-line typescript/no-explicit-any -- the program's result, an argument of the text renderer
  any,
  unknown,
  unknown,
  // oxlint-disable-next-line typescript/no-explicit-any -- the Extensions, which shape the steps the program is given
  ReadonlyArray<any>,
  // oxlint-disable-next-line typescript/no-explicit-any -- the policy's requirements, which shape the steps the program is given
  any,
  unknown,
  unknown,
  unknown,
  unknown
>;

/** The Agent's Tools: every Extension's Toolkit merged. */
export type AgentTools<Use> = Toolkit.MergeRecords<
  Use extends Extension.Extension<infer Tools, infer _E, infer _R> ? Tools : never
>;

/** Throws a `TypeError` naming the Extension when it lists two Commands of one name. */
export const checkParts = (name: string, parts: AnyParts) => {
  const names = new Set<string>();
  for (const command of parts.commands ?? []) {
    if (names.has(command.name)) {
      throw new TypeError(`Extension "${name}" has two Commands named "${command.name}"`);
    }
    names.add(command.name);
  }
};

/** Throws a `TypeError` naming both Extensions when two define a Tool or a Command of one name. */
export const checkClashes = (
  extensions: ReadonlyArray<{ readonly name: string; readonly parts: AnyParts }>,
) => {
  const tools = new Map<string, string>();
  const commands = new Map<string, string>();
  for (const { name, parts } of extensions) {
    // By Tool name, which is what the Model calls, whatever key the Toolkit holds it under.
    const names = Object.values(parts.tools?.tools ?? {}).map(
      // oxlint-disable-next-line typescript/no-unsafe-return -- Effect types `Tool.Any`'s name as `any`; it is the Tool's name
      (tool): string => tool.name,
    );
    for (const tool of new Set(names)) {
      const owner = tools.get(tool);
      if (owner !== undefined) {
        throw new TypeError(
          `Tool "${tool}" is defined by both Extension "${owner}" and Extension "${name}"`,
        );
      }
      tools.set(tool, name);
    }
    for (const { name: command } of parts.commands ?? []) {
      const owner = commands.get(command);
      if (owner !== undefined) {
        throw new TypeError(
          `Command "${command}" is defined by both Extension "${owner}" and Extension "${name}"`,
        );
      }
      commands.set(command, name);
    }
  }
};
