import { Cause, Context, Effect, Exit, Fiber, Predicate, Schema, Stream, Struct } from "effect";
import type { Types } from "effect";
import { AiError, Response, Tool } from "effect/ai";
import type { Prompt, Toolkit } from "effect/ai";
import { ToolRegistrationError } from "./errors.js";
import type { ExecutionLimitError } from "./errors.js";
import { Approver } from "./approver.js";
import type { StepOptions, TurnControl } from "./step.js";
import type { TurnId } from "./turn.js";

/** One local Tool Call as policy sees it, with its once-decoded parameters. */
export type ToolCallRequest<Tools extends Record<string, Tool.Any>> = {
  readonly [Name in keyof Tools]: {
    readonly toolCallId: string;
    readonly name: Name;
    readonly params: Tool.Parameters<Tools[Name]>;
  };
}[keyof Tools];

/**
 * An author decision for one Tool Call. `ask` requires an Approval; nobody present denies. An ask
 * may give the Approver a reason, and a denial may tell the Model one; a reason is kept in the
 * conversation and sent to the Provider, so it must hold no secret.
 */
export type ToolDecision =
  | "allow"
  | "ask"
  | "deny"
  | { readonly ask: string; readonly deny?: never }
  | { readonly deny: string; readonly ask?: never };

/** A decision as the gate enforces it, its reason apart. */
interface Verdict {
  readonly kind: "allow" | "ask" | "deny";
  readonly reason: string | undefined;
}

/** Only an explicit allow or ask is one: anything else, whatever its shape, denies. */
const verdictOf = (decision: ToolDecision): Verdict =>
  decision === "allow" || decision === "ask"
    ? { kind: decision, reason: undefined }
    : Predicate.isObject(decision) && decision.ask !== undefined
      ? { kind: "ask", reason: decision.ask }
      : { kind: "deny", reason: Predicate.isObject(decision) ? decision.deny : undefined };

const strictness = { allow: 0, ask: 1, deny: 2 } as const;

/**
 * A local Tool result of a controlled Step: the native result part, whose failure may also be the
 * gate's denial, an `AiError` given to every Tool whatever its failure mode.
 */
export type StepToolResult<Tools extends Record<string, Tool.Any>> = {
  readonly [Name in keyof Tools]: Name extends string
    ? Response.ToolResultPart<
        Name,
        Tool.Success<Tools[Name]>,
        Tool.FailureResult<Tools[Name]> | AiError.AiError
      >
    : never;
}[keyof Tools];

/**
 * One local Tool Call as dispatch uses it. `params` is the value in the checked copy of the
 * response, so the Approver, the Tool's decoder and the conversation all get the same value, and a
 * later change to the Provider's own object reaches none of them.
 */
export interface LocalCall {
  readonly id: string;
  readonly name: string;
  readonly params: Schema.Json;
}

const RegistrationId: unique symbol = Symbol("mitome/LocalTools");

/** The author's handlers and the services they captured; reached only by `dispatch`. */
export interface Registration<Tools extends Record<string, Tool.Any>> {
  readonly handlers: Toolkit.HandlersFrom<Tools>;
  readonly context: Context.Context<never>;
}

/**
 * Native Tools with their handlers, registered once for controlled Steps. The handlers are
 * reachable only through controlled dispatch, not through this value's public fields.
 */
export interface LocalTools<Tools extends Record<string, Tool.Any>> {
  readonly toolkit: Toolkit.Toolkit<Tools>;
  /** @internal */
  readonly [RegistrationId]: Registration<Tools>;
}

/**
 * Registers native Tools with an ordinary handler map or an Effect building one. The builder runs
 * once, here, and its handlers keep the services it captured; each dispatch still runs with the
 * invoking Turn's services and Scope in precedence. Rejects Tool names that disagree with their
 * keys, duplicate ids, a Tool without its own handler, and Tool variants a controlled Step cannot
 * yet authorize (provider-defined, dynamic and client-executed Tools). Duplicate names that
 * `Toolkit.make` already discarded cannot be detected.
 */
export const localTools = Effect.fnUntraced(function* <
  Tools extends Record<string, Tool.Any>,
  EX = never,
  RX = never,
>(
  toolkit: Toolkit.Toolkit<Tools>,
  build: Toolkit.HandlersFrom<Tools> | Effect.Effect<Toolkit.HandlersFrom<Tools>, EX, RX>,
): Effect.fn.Return<LocalTools<Tools>, EX | ToolRegistrationError, RX> {
  const ids = new Set<string>();
  for (const [key, tool] of Object.entries(toolkit.tools)) {
    if (key !== tool.name || ids.has(tool.id)) {
      return yield* new ToolRegistrationError({ detail: `Ambiguous Tool binding "${key}"` });
    }
    if (Tool.isProviderDefined(tool) || Tool.isDynamic(tool) || Tool.isClientExecuted(tool)) {
      return yield* new ToolRegistrationError({
        detail: `Tool "${key}" is not an ordinary Effect-Schema Tool`,
      });
    }
    ids.add(tool.id);
  }
  const context = yield* Effect.context<RX>();
  const handlers = Effect.isEffect(build) ? yield* build : build;
  // A Toolkit typed only as a record of Tools can hold a Tool its handler map does not bind.
  if (!Object.keys(toolkit.tools).every((name) => Object.hasOwn(handlers, name))) {
    return yield* new ToolRegistrationError({
      detail: "A registered Tool has no handler of its own",
    });
  }
  const registered: LocalTools<Tools> = { toolkit, [RegistrationId]: { handlers, context } };
  Object.defineProperty(registered, RegistrationId, { enumerable: false });
  return registered;
});

/**
 * The services code other than the Tool gate runs with: Tool handlers, a Tool's own risk flag,
 * restrictions, Extension setups and Commands. Only the gate asks the Host's Approver (ADR-0059).
 */
export const withoutApprover = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, Approver, undefined);

// oxlint-disable-next-line quality/no-unsafe-dictionary-type -- the fields of a record not yet checked, which can hold anything
type Fields = Readonly<Record<string, unknown>>;

/** Whether `Schema.Json` reads `value` field by field: a record whose prototype has no prototype. */
const isPlainRecord = (value: unknown): value is Fields => {
  if (!Predicate.isObject(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
};

/**
 * Freezes arrays and plain objects (matching `Schema.Json`, cross-realm included) in place, all
 * the way down. Other values (Dates, Maps, class instances) are left as they are.
 */
const freezePlainData = <A>(value: A): void => {
  const seen = new Set<object>();
  // A work list rather than recursion, so nesting as deep as `Schema.Json` accepts is frozen too.
  // oxlint-disable-next-line typescript/no-restricted-types -- property values of an arbitrary input are unknown until inspected
  const pending: Array<unknown> = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (!Predicate.isObjectOrArray(next) || seen.has(next)) {
      continue;
    }
    if (!Array.isArray(next) && !isPlainRecord(next)) {
      continue;
    }
    seen.add(next);
    Object.freeze(next);
    for (const key of Reflect.ownKeys(next)) {
      pending.push(Object.getOwnPropertyDescriptor(next, key)?.value);
    }
  }
};

const denial = (description: string, reason?: string) =>
  AiError.make({
    module: "mitome",
    method: "step",
    reason: new AiError.UnknownError({
      description: reason === undefined ? description : `${description}: ${reason}`,
    }),
  });

// A Tool's failure codec can encode a denial without its reason, so a denial is encoded as the
// `AiError` it is whatever the Tool's failure mode or schema (ADR-0019, ADR-0059).
const encodeDenial = Schema.encodeEffect(Schema.toCodecJson(AiError.AiError));

/** Runs `operation` on its own child fiber and waits for it, including when interrupted. */
const owned = <A, E, R>(operation: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const child = yield* Effect.forkChild(restore(operation));
      return yield* restore(Fiber.join(child)).pipe(Effect.ensuring(Fiber.interrupt(child)));
    }),
  );

/** Whether a Tool's own risk flag asks for an Approval; a failing predicate denies. */
const toolDefault = <Tools extends Record<string, Tool.Any>>(
  tool: Tool.Any,
  request: ToolCallRequest<Tools>,
  prompt: Prompt.Prompt,
): Effect.Effect<ToolDecision> => {
  const needsApproval = tool.needsApproval;
  if (needsApproval === undefined || needsApproval === false) {
    return Effect.succeed("allow");
  }
  if (needsApproval === true) {
    return Effect.succeed("ask");
  }
  return Effect.suspend(() => {
    const flagged = needsApproval(request.params, {
      toolCallId: request.toolCallId,
      messages: prompt.content,
    });
    return Effect.isEffect(flagged) ? flagged : Effect.succeed(flagged);
  }).pipe(Effect.map((flagged): ToolDecision => (flagged ? "ask" : "allow")));
};

/**
 * Fails closed on defects and synchronous throws while keeping interruption native. Callers
 * suspend the callback so a synchronous throw becomes a defect here, not before this boundary.
 * Callbacks carry no typed error channel (`E = never`), so an interrupted Cause propagates
 * unchanged with its exact order and annotations.
 */
const orDeny = <A>(effect: Effect.Effect<A>, denied: A): Effect.Effect<A> =>
  Effect.catchCause(effect, (cause) =>
    Cause.hasInterrupts(cause) ? Effect.failCause(cause) : Effect.succeed(denied),
  );

/**
 * Runs one local Tool Call through native handling, which decodes its parameters once and then
 * enters the gate with that value: policy (or the Tool's own flag), then restrictions, the
 * strictest winning, then the Approver for an ask, then one reserved dispatch. A denial is the
 * failed result the Model is told; a reached dispatch limit fails with `ExecutionLimitError`.
 */
export const dispatch = Effect.fnUntraced(function* <Tools extends Record<string, Tool.Any>, R>(
  registered: LocalTools<Tools>,
  options: Pick<StepOptions<Tools, R>, "policy" | "restrictions">,
  turnId: TurnId,
  control: TurnControl,
  prompt: Prompt.Prompt,
  call: LocalCall,
) {
  // Policy and the Approver run with exactly the Step caller's services, never the registration's.
  const trusted = yield* Effect.context<R>();
  // Everything below, the handler included, runs without the Approver; only `trusted` holds it.
  return yield* withoutApprover(
    Effect.gen(function* () {
      const { handlers, context } = registered[RegistrationId];
      const tools: Record<string, Tool.Any> = registered.toolkit.tools;
      // What restrictions run with: the Step caller's services without the Approver.
      const services = yield* Effect.context<R>();
      const decide = (request: ToolCallRequest<Tools>) =>
        Effect.gen(function* () {
          const tool = tools[call.name];
          // Unreachable: a response is classified against these Tools, so its call names one.
          if (tool === undefined) {
            return yield* denial("Tool call names no registered Tool");
          }
          const { policy, restrictions = [] } = options;
          const decided = yield* orDeny(
            policy === undefined
              ? toolDefault(tool, request, prompt)
              : Effect.setContext(
                  Effect.suspend(() => policy(request)),
                  trusted,
                ),
            "deny",
          );
          let verdict = verdictOf(decided);
          for (const restriction of restrictions) {
            const restricted = verdictOf(
              yield* orDeny(
                Effect.setContext(
                  Effect.suspend(() => restriction(request)),
                  services,
                ),
                "deny",
              ),
            );
            // Only a stricter decision replaces it, so the first of the strictest kind keeps its reason.
            if (strictness[restricted.kind] > strictness[verdict.kind]) {
              verdict = restricted;
            }
          }
          if (verdict.kind === "deny") {
            return yield* denial("Tool call was denied by policy", verdict.reason);
          }
          if (verdict.kind === "ask") {
            const approver = Context.get(trusted, Approver);
            if (approver === undefined) {
              return yield* denial("Tool call needs approval and nobody is present to give it");
            }
            const answer = yield* orDeny(
              Effect.setContext(
                Effect.suspend(() =>
                  approver.decide({
                    turnId,
                    toolCallId: call.id,
                    name: call.name,
                    params: call.params,
                    ...(verdict.reason === undefined ? undefined : { reason: verdict.reason }),
                  }),
                ),
                trusted,
              ),
              "deny",
            );
            // Only an explicit yes dispatches, and only a string is a reason: an Approver may come
            // from another copy of the package.
            if (answer !== "allow") {
              const reason = Predicate.hasProperty(answer, "deny") ? answer.deny : undefined;
              return yield* denial(
                "Tool call was not approved",
                Predicate.isString(reason) ? reason : undefined,
              );
            }
          }
          yield* control.reserve("dispatches");
        });
      // Set once, by the gate, when it refuses the call; read after native handling ends.
      let refusal: AiError.AiError | ExecutionLimitError | undefined;
      // A spread defines own properties, so a Tool named `__proto__` keeps an own binding.
      const checked: Toolkit.HandlersFrom<Tools> = { ...handlers };
      const writable: Types.Mutable<typeof checked> = checked;
      for (const name of Struct.keys(checked)) {
        const handler = checked[name];
        writable[name] = (params, handlerContext) => {
          // `params` is the value native handling decoded for this handler's own Tool. Frozen before
          // any callback sees it, so the handler runs with exactly the arguments that were checked.
          freezePlainData(params);
          return decide({ toolCallId: call.id, name, params }).pipe(
            Effect.tapError((error) => Effect.sync(() => void (refusal = error))),
            // Native handling needs a failure to stop at; the Step fails with the limit itself.
            Effect.catchTag("ExecutionLimitError", () =>
              denial("Turn reached its local Tool dispatch limit"),
            ),
            // Called only once the decision allows: calling a handler can itself act.
            Effect.andThen(() => handler(params, handlerContext)),
          );
        };
      }
      const exit = yield* Effect.exit(
        owned(
          Effect.gen(function* () {
            // Frozen before `handle` decodes it, so the JSON the Approver is shown is what was decoded.
            freezePlainData(call.params);
            const handlerContext = yield* registered.toolkit
              .toHandlers(checked)
              .pipe(Effect.provideContext(context));
            const ready = yield* registered.toolkit.pipe(Effect.provideContext(handlerContext));
            // Consume the whole result Stream so handler work and cleanup settle here.
            const stream = yield* ready.handle(call.name, call.params, call.id);
            const final = yield* Stream.runFold(
              stream,
              (): Stream.Success<typeof stream> | undefined => undefined,
              (latest, output) => (output.preliminary ? latest : output),
            );
            if (final === undefined) {
              return yield* Effect.die(new Error("Tool produced no result"));
            }
            return Response.makePart("tool-result", {
              id: call.id,
              name: call.name,
              result: final.result,
              encodedResult: final.encodedResult,
              // What the Model is sent in place of the encoded result, as native resolution carries it.
              ...(final.modelOutput === undefined ? undefined : { modelOutput: final.modelOutput }),
              isFailure: final.isFailure,
              providerExecuted: false,
              preliminary: false,
            });
          }),
        ),
      );
      if (Predicate.isTagged(refusal, "ExecutionLimitError")) {
        return yield* refusal;
      }
      // The Model is told of every denial: an error-mode Tool gets the failed result a return-mode
      // Tool gets. A denied call's handler never ran, so whatever native handling made of the denial
      // is replaced. A defect beside it propagates, and so does an interruption: an interrupted
      // dispatch is not a denial.
      const result =
        refusal !== undefined && !Exit.hasDies(exit) && !Exit.hasInterrupts(exit)
          ? Response.makePart("tool-result", {
              id: call.id,
              name: call.name,
              result: refusal,
              encodedResult: yield* encodeDenial(refusal),
              isFailure: true,
              providerExecuted: false,
              preliminary: false,
            })
          : yield* exit;
      // SAFETY: the part pairs this registered Tool's name with its native, validated result.
      return result as StepToolResult<Tools>;
    }),
  );
});
