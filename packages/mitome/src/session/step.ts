import { Context, Data, Effect, Predicate, Schema } from "effect";
import { LanguageModel, Prompt } from "effect/ai";
import type { AiError, Response, Tool, Toolkit } from "effect/ai";
import { IncompleteStepError, StepProtocolError } from "./errors.js";
import type { ExecutionLimitError, SessionFencedError, SessionSaveError } from "./errors.js";
import { dispatch } from "./gate.js";
import type {
  LocalCall,
  LocalTools,
  StepToolResult,
  ToolCallRequest,
  ToolDecision,
} from "./gate.js";
import { keepMessage } from "./message.js";
import { Turn } from "./turn.js";
import type { ExecutionLimits } from "./turn.js";

/** Options for one controlled Step. `R` is what its policy and restrictions need. */
export interface StepOptions<Tools extends Record<string, Tool.Any>, R = never> {
  /** The Tools exposed to the Model; only these calls are dispatched locally. */
  readonly tools?: LocalTools<Tools>;
  /** Static Instructions prepended to this Step's Model Context as a system Message; never staged. */
  readonly instructions?: string;
  /** Native Tool-choice intent. It is not authority and does not replace output validation. */
  readonly toolChoice?: LanguageModel.GenerateTextOptions<Tools>["toolChoice"];
  /**
   * Decides each call once, after its parameters are decoded. Without it a Tool's own
   * `needsApproval` asks. A defect or throw denies. Plain objects and arrays in the parameters
   * are deeply frozen, so the handler receives exactly the arguments policy decided on: a write to
   * them is ignored, or denies the call if it throws out of the callback. Other values, such as a
   * decoded `Date`, a `Map` or a class instance, are not frozen, and mutating one changes what the
   * handler receives. The Approver is shown the JSON the Model sent, without fields the Tool does
   * not declare, not this decoded value.
   */
  readonly policy?: (call: ToolCallRequest<Tools>) => Effect.Effect<ToolDecision, never, R>;
  /**
   * Each sees every call after `policy` (or the Tool's own flag) and can only tighten its decision:
   * the strictest wins, deny over ask over allow. A defect or throw denies. They see the
   * parameters frozen exactly as `policy` does, with the same limits, and no Approver.
   */
  readonly restrictions?: ReadonlyArray<
    (call: ToolCallRequest<Tools>) => Effect.Effect<ToolDecision, never, R>
  >;
}

type StepResultCases<Tools extends Record<string, Tool.Any>> = Data.TaggedEnum<{
  /**
   * The Model response is complete. `response` is the original native response; `results` are
   * this Step's separately resolved local Tool results, which the response's own getters do not
   * include. Its conversation contribution has been committed, with whatever was staged before it,
   * as one Entry; a response that contributes nothing, with nothing staged before it, commits none.
   */
  Complete: {
    readonly response: LanguageModel.GenerateTextResponse<Tools, "encoded">;
    readonly results: ReadonlyArray<StepToolResult<Tools>>;
  };
  /**
   * The Model response explicitly reports it is incomplete. No local Tool ran and nothing was
   * staged; the program decides what to do next.
   */
  Incomplete: {
    readonly response: LanguageModel.GenerateTextResponse<Tools, "encoded">;
    readonly reason: IncompleteStepError["reason"];
  };
}>;

export type CompleteStep<Tools extends Record<string, Tool.Any>> = Extract<
  StepResult<Tools>,
  { readonly _tag: "Complete" }
>;

interface StepResultDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: StepResultCases<Extract<this["A"], Record<string, Tool.Any>>>;
}

/** The outcome of a successfully returned controlled Step. */
export type StepResult<Tools extends Record<string, Tool.Any>> = Data.TaggedEnum.Kind<
  StepResultDefinition,
  Tools
>;
const { Complete, Incomplete } = Data.taggedEnum<StepResultDefinition>();

const protocol = (reason: StepProtocolError["reason"], detail: string) =>
  new StepProtocolError({ reason, detail });

const hasApprovalArtifact = (prompt: Prompt.Prompt) =>
  prompt.content.some(
    (message) =>
      message.role !== "system" &&
      message.content.some(
        (part) => part.type === "tool-approval-request" || part.type === "tool-approval-response",
      ),
  );

/** A checked response: its explicit incomplete finish reason, or what to dispatch and keep. */
type Classified =
  | IncompleteStepError["reason"]
  | {
      /** Local calls to dispatch, in response order. */
      readonly calls: ReadonlyArray<LocalCall>;
      /** The response as the conversation keeps it: checked, and detached from the Provider's objects. */
      readonly messages: ReadonlyArray<Prompt.Message>;
    };

/**
 * Validates the whole response before anything local runs; never trusts the first-finish getter.
 * Contradictory data is malformed even in an incomplete response, and so is a response whose
 * contribution to the conversation is not plain data (Tool Call parameters a binding let through
 * as live values, say): it is refused here, typed, rather than die when staged after its Tools
 * ran. Only local Tools are exposed
 * (native decoding rejects calls to any other name), so a Provider-executed call or a Tool result
 * inside the response can only be contradictory: remote capabilities need their own pre-request
 * grants, which controlled Steps do not yet support.
 */
const classify = Effect.fnUntraced(function* (
  content: ReadonlyArray<Response.AnyPart>,
): Effect.fn.Return<Classified, StepProtocolError> {
  const finishes = content.filter((part) => part.type === "finish");
  if (finishes.length > 1) {
    return yield* protocol("malformed-response", "Response has more than one finish part");
  }
  if (content.some((part) => part.type === "tool-approval-request")) {
    return yield* protocol(
      "unsupported-continuation",
      "Provider-deferred approval is not supported",
    );
  }
  const ids = new Set<string>();
  for (const part of content) {
    if (part.type === "tool-result") {
      return yield* protocol(
        "malformed-response",
        `Response carries a result for Tool Call "${part.id}"`,
      );
    }
    if (part.type !== "tool-call") {
      continue;
    }
    if (ids.has(part.id)) {
      return yield* protocol("malformed-response", `Duplicate Tool Call id "${part.id}"`);
    }
    if (part.providerExecuted) {
      return yield* protocol(
        "malformed-response",
        `Provider claims to have executed local Tool "${part.name}"`,
      );
    }
    ids.add(part.id);
  }
  const messages: Array<Prompt.Message> = [];
  const local: Array<LocalCall> = [];
  for (const message of Prompt.fromResponseParts(content).content) {
    const checked = yield* keepMessage(message).pipe(
      Effect.catchTag("SchemaError", (error) =>
        Effect.fail(
          protocol(
            "malformed-response",
            `Response's ${message.role} Message is not plain data: ${error.message}`,
          ),
        ),
      ),
    );
    messages.push(checked);
    if (checked.role !== "assistant") {
      continue;
    }
    for (const part of checked.content) {
      // Narrows, for the type, parameters `MessageJson` has already read back as JSON.
      if (part.type === "tool-call" && Schema.is(Schema.Json)(part.params)) {
        local.push({ id: part.id, name: part.name, params: part.params });
      }
    }
  }
  const finish = finishes[0];
  if (finish?.reason === "pause") {
    return yield* protocol("unsupported-continuation", "Provider paused the response");
  }
  if (finish !== undefined && finish.reason !== "stop" && finish.reason !== "tool-calls") {
    return finish.reason;
  }
  if (finish?.reason === "tool-calls" && ids.size === 0) {
    return yield* protocol("malformed-response", "Finish reports Tool Calls but has none");
  }
  for (const call of local) {
    ids.delete(call.id);
  }
  const [unchecked] = ids;
  if (unchecked !== undefined) {
    return yield* protocol(
      "malformed-response",
      `Tool Call "${unchecked}" has no plain parameters`,
    );
  }
  return { calls: local, messages };
});

/**
 * A Tool result as the conversation keeps it: its checked copy, which is what the Step stages. The
 * handler has run, so a result that is not plain data is no protocol failure: a loose schema
 * (`Schema.Unknown`) let a live value reach the conversation, which only the Tool's author can fix.
 * A top-level undefined encoded result has no data form, so Providers and the Transcript receive
 * null: the Toolkit's JSON codecs encode `Schema.Void` as null, but `Schema.Any` keeps undefined.
 * The returned results keep their encodings.
 */
const keepResult = Effect.fnUntraced(function* (
  part: Response.ToolResultPart<string, unknown, unknown>,
) {
  const parts: Array<Prompt.ToolMessagePart> = [];
  const carried = part.encodedResult === undefined ? { ...part, encodedResult: null } : part;
  for (const message of Prompt.fromResponseParts([carried]).content) {
    const checked = yield* keepMessage(message).pipe(
      Effect.catchTag("SchemaError", (error) =>
        Effect.die(
          new Error(
            `Tool "${part.name}" returned a result whose encoded form is not plain data; give it a schema that encodes it: ${error.message}`,
            { cause: error },
          ),
        ),
      ),
    );
    if (checked.role === "tool") {
      parts.push(...checked.content);
    }
  }
  return parts;
});

// The key under which a Turn keeps its TurnControl. No entry point exports it, so code outside the
// package cannot name that field.
export const TurnControlId: unique symbol = Symbol("mitome/TurnControl");

/**
 * The Turn side of the controlled-Step protocol, kept on the Turn under `TurnControlId`; only
 * `Session.make` builds one and only a controlled Step uses it. Every generation and dispatch first
 * reserves, and `reserve` is a defect once the Turn has ended or its Session is released: a Turn
 * handle that escaped its Turn authorizes nothing.
 */
export interface TurnControl {
  /**
   * Runs one whole controlled Step while holding this Turn's single Step permit, so Steps of the
   * same Turn run one after another in arrival order. Waiting is interruptible and releases
   * nothing it never took. A fenced Session admits no Step. The Step's own callbacks hold the
   * permit, so `step` refuses to start another Step of this control from them.
   */
  readonly admit: <A, E, R>(
    step: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | SessionFencedError, R>;
  /** The Model Context: committed history followed by this Turn's staged Messages. */
  readonly prompt: Effect.Effect<Prompt.Prompt>;
  /**
   * Commits the staged Messages, if any, as one Entry: stored, then published. Uninterruptible
   * once started; Messages a failed commit did not publish stay staged.
   */
  readonly commit: Effect.Effect<void, SessionSaveError | SessionFencedError>;
  /** Reserves one unit, failing without reserving when the bound is already reached. */
  readonly reserve: (limit: keyof ExecutionLimits) => Effect.Effect<void, ExecutionLimitError>;
}

/**
 * The controls of the Turns whose controlled Step the current fiber is running inside, including
 * its callbacks. Keyed by what owns the permit, so a copy of a Turn is the same Turn.
 */
const enteredSteps = Context.Reference<ReadonlySet<TurnControl>>("mitome/EnteredControlledSteps", {
  defaultValue: () => new Set(),
});

/**
 * Performs one controlled Step in the current Turn. Builds the Model Context from any
 * Instructions, committed history and this Turn's staged Messages, reserves one generation,
 * generates without native Tool resolution and validates the whole response. An explicitly
 * incomplete response returns `Incomplete` with nothing run, staged or committed. Otherwise its
 * local Tool Calls run one at a time, each decided
 * once and dispatched only after its handler work and result Stream finish, and the response with
 * those results is staged and everything staged, if anything, is committed as one Entry. A commit
 * that fails with `SessionSaveError` fails the Step with nothing published; what it did not
 * publish stays staged. A Step of a Session fenced by an earlier commit fails with
 * `SessionFencedError` before its Model request. Native approval artifacts in the Prompt are
 * rejected before generation.
 * Provider, handler and codec failures, defects and interruption propagate unchanged; library
 * denials are native `AiError`s returned to the Model as failed Tool results, encoded with the
 * `AiError` JSON codec whatever the Tool's failure mode or schema so the Model reads the reason.
 */
export const step = <Tools extends Record<string, Tool.Any> = {}, R = never>(
  options: StepOptions<Tools, R> = {},
): Effect.Effect<
  StepResult<Tools>,
  | AiError.AiError
  | Schema.SchemaError
  | StepProtocolError
  | ExecutionLimitError
  | SessionSaveError
  | SessionFencedError
  | Tool.HandlerError<Tools[keyof Tools]>,
  | LanguageModel.LanguageModel
  | Turn
  | Tool.HandlerServices<Tools[keyof Tools]>
  // Native generation with Tool resolution disabled may encode parameters, so the parameter codec's
  // encoding services stay a requirement.
  | Tool.ParametersEncodingServices<Tools[keyof Tools]>
  | R
> =>
  Effect.gen(function* () {
    const turn = yield* Turn;
    const control = turn[TurnControlId];
    const entered = yield* enteredSteps;
    // A Step's own callbacks (Model, policy, restrictions, Approver, handlers) run while
    // it holds its Turn's permit; starting another Step of that Turn from them would wait for
    // itself forever.
    if (entered.has(control)) {
      return yield* Effect.die(
        new Error("A controlled Step cannot start another Step of its Turn from its own callbacks"),
      );
    }
    return yield* control
      .admit(admitted(turn, options))
      .pipe(Effect.provideService(enteredSteps, new Set([...entered, control])));
  });

/** The whole controlled Step, run once its Turn has admitted it. */
const admitted = Effect.fnUntraced(function* <Tools extends Record<string, Tool.Any>, R>(
  turn: Turn["Service"],
  options: StepOptions<Tools, R>,
) {
  const control = turn[TurnControlId];
  // Read once, so the handlers that run belong to the registration the Model was shown.
  const registered = options.tools;
  const model = yield* LanguageModel.LanguageModel;
  const conversation = yield* control.prompt;
  if (hasApprovalArtifact(conversation)) {
    return yield* protocol("approval-artifact", "Prompt carries native approval parts");
  }
  const prompt =
    options.instructions === undefined
      ? conversation
      : Prompt.concat(
          Prompt.fromMessages([Prompt.systemMessage({ content: options.instructions })]),
          conversation,
        );
  // SAFETY: without a registration no Tools are exposed; the empty record is the default `{}`.
  const tools = (registered?.toolkit.tools ?? {}) as Tools;
  // Native handling can never dispatch through this toolkit: controlled dispatch is below.
  const toolkit: Toolkit.WithHandler<Tools> = {
    tools,
    handle: () => Effect.die(new Error("Controlled Steps dispatch Tools themselves")),
  };
  yield* control.reserve("generations");
  const response = yield* model.generateText({
    prompt,
    toolkit,
    toolChoice: options.toolChoice,
    disableToolCallResolution: true,
  });
  const classified = yield* classify(response.content);
  if (Predicate.isString(classified)) {
    return Incomplete({ response, reason: classified });
  }
  const results: Array<StepToolResult<Tools>> = [];
  const resultParts: Array<Prompt.ToolMessagePart> = [];
  if (registered !== undefined) {
    for (const call of classified.calls) {
      const part = yield* dispatch(registered, options, turn.id, control, prompt, call);
      results.push(part);
      resultParts.push(...(yield* keepResult(part)));
    }
  }
  yield* turn.stage(
    ...classified.messages,
    ...(resultParts.length === 0 ? [] : [Prompt.toolMessage({ content: resultParts })]),
  );
  yield* control.commit;
  return Complete({ response, results });
});

/**
 * The default loop: repeats `step` while the previous Step resolved local Tool Calls and returns
 * the final completed Step. An incomplete response fails with `IncompleteStepError`; reaching an
 * execution limit fails with that Step's `ExecutionLimitError`; a failed commit fails with that
 * Step's error. Each completed Step has committed what it staged.
 */
export const loop = <Tools extends Record<string, Tool.Any> = {}, R = never>(
  options: StepOptions<Tools, R> = {},
): Effect.Effect<
  CompleteStep<Tools>,
  | AiError.AiError
  | Schema.SchemaError
  | StepProtocolError
  | ExecutionLimitError
  | SessionSaveError
  | SessionFencedError
  | IncompleteStepError
  | Tool.HandlerError<Tools[keyof Tools]>,
  | LanguageModel.LanguageModel
  | Turn
  | Tool.HandlerServices<Tools[keyof Tools]>
  // Native generation with Tool resolution disabled may encode parameters, so the parameter codec's
  // encoding services stay a requirement.
  | Tool.ParametersEncodingServices<Tools[keyof Tools]>
  | R
> =>
  Effect.gen(function* () {
    while (true) {
      const result = yield* step(options);
      if (Predicate.isTagged(result, "Incomplete")) {
        return yield* new IncompleteStepError({ reason: result.reason });
      }
      if (result.results.length === 0) {
        return result;
      }
    }
  });
