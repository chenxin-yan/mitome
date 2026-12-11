// Compile-only fixture: the @ts-expect-error lines are the negative controls, so the language
// service's duplicate context/error diagnostics are skipped here.
// oxlint-disable-next-line jsdoc/check-tag-names
/** @effect-diagnostics missingEffectContext:skip-file missingEffectError:skip-file missingLayerContext:skip-file */
import { Context, Data, Effect, Schema } from "effect";
import type { Scope, Types } from "effect";
import { LanguageModel, Tool, Toolkit } from "effect/ai";
import type { AiError } from "effect/ai";
import { Agent, Command, Extension, Session, Turn } from "../../src/index.js";
import type {
  CommandFailedError,
  EntryId,
  CommandNotFoundError,
  SessionBusyError,
  SessionFencedError,
  SessionReleasedError,
  SessionSaveError,
  TextMappingError,
  ToolRegistrationError,
  TranscriptError,
  TranscriptSelectionError,
  TurnId,
} from "../../src/index.js";

const exact = <X, Y>(equal: Types.Equals<X, Y>) => equal;

class Store extends Context.Service<Store, { readonly add: (text: string) => void }>()(
  "fixture/Store",
) {}
class Disk extends Context.Service<Disk, { readonly path: string }>()("fixture/Disk") {}
class Rules extends Context.Service<Rules, { readonly strict: boolean }>()("fixture/Rules") {}
class Clock extends Context.Service<Clock, { readonly now: number }>()("fixture/Clock") {}
class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {}) {}
class Full extends Schema.TaggedError<Full, { readonly brand: unique symbol }>()("Full", {}) {}

const Add = Tool.make("add", {
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
  failure: Full,
});
const Fetch = Tool.make("fetch", {
  parameters: Schema.Struct({ url: Schema.String }),
  success: Schema.String,
  failureMode: "return",
});

const NotesKit = Toolkit.make(Add);

// A setup needs Disk from outside and may fail; its Scope is the Session's own. Its policy needs
// Rules and its Command needs Clock, from outside too; the handlers close over its state.
const notes = Extension.make(
  "notes",
  Effect.gen(function* () {
    const disk = yield* Disk;
    if (disk.path === "") {
      return yield* new StoreError();
    }
    yield* Effect.addFinalizer(() => Effect.void);
    const added: Array<string> = [];
    return {
      tools: NotesKit,
      handlers: NotesKit.of({ add: ({ text }) => Effect.sync(() => (added.push(text), text)) }),
      // Extension policies see untyped calls: the Tool may belong to another Extension.
      policy: (call: Extension.ToolCall) =>
        Effect.map(Rules, (rules) =>
          rules.strict && call.name !== "add" ? ("ask" as const) : ("allow" as const),
        ),
      commands: [
        Command.make("notes", {
          description: "List the notes",
          run: () => Effect.as(Clock, Command.reply(added.join(", "))),
        }),
      ],
    };
  }),
);
const web = Extension.make("web", {
  tools: Toolkit.make(Fetch),
  handlers: { fetch: ({ url }) => Effect.succeed(url) },
  instructions: "Cite every page.",
});

export const extensionContracts = [
  exact<
    typeof notes,
    Extension.Extension<{ readonly add: typeof Add }, StoreError, Disk | Rules | Clock>
  >(true),
  exact<typeof web, Extension.Extension<{ readonly fetch: typeof Fetch }>>(true),
];

// The policy a record exposes still says what it needs at its Step, the Turn and the Scope, while
// the Extension's `R` leaves them out; so does the policy of a record a setup returns.
const turnPolicy = (call: Extension.ToolCall) =>
  Effect.map(Turn, (turn) =>
    turn.id === call.toolCallId ? ("deny" as const) : ("allow" as const),
  );
const steady = Extension.make("steady", { policy: turnPolicy });
const steadySetup = Extension.make("steady", Effect.succeed({ policy: turnPolicy }));
declare const steadyRecord: Exclude<
  (typeof steady)["parts"],
  Effect.Effect<unknown, unknown, unknown>
>;
declare const steadySetupRecord: Effect.Success<
  Extract<(typeof steadySetup)["parts"], Effect.Effect<unknown, unknown, unknown>>
>;
export const policyContracts = [
  exact<typeof steady, Extension.Extension<{}, never, never>>(true),
  exact<typeof steadySetup, Extension.Extension<{}, never, never>>(true),
  exact<
    Effect.Services<ReturnType<NonNullable<(typeof steadyRecord)["policy"]>>>,
    Turn | Scope.Scope
  >(true),
  exact<
    Effect.Services<ReturnType<NonNullable<(typeof steadySetupRecord)["policy"]>>>,
    Turn | Scope.Scope
  >(true),
];

// A setup or a Command never has a Turn: requiring one fails where it is defined, while an optional
// lookup compiles.
Extension.make(
  "turned",
  // @ts-expect-error A setup has no Turn.
  Effect.as(Turn, {}),
);
// @ts-expect-error A Command has no Turn.
Command.make("turned", {
  description: "Needs a Turn",
  run: () => Effect.as(Turn, Command.reply("")),
});
export const optionalTurn = [
  Extension.make("optional", Effect.as(Effect.serviceOption(Turn), {})),
  Command.make("optional", {
    description: "Looks for a Turn",
    run: () => Effect.as(Effect.serviceOption(Turn), Command.reply("")),
  }),
];

// The default program: string in, the final text out, everything the loop needs left open.
const plain = Agent.make({ instructions: "Be brief.", use: [notes, web] });
const plainSession = Session.make(plain);
type PlainSession = Effect.Success<typeof plainSession>;
const continued = Session.make(plain, { transcript: { latest: "/work" } });

export const defaultContracts = [
  exact<Parameters<PlainSession["run"]>[0], string>(true),
  exact<Effect.Success<ReturnType<PlainSession["run"]>>, string>(true),
  exact<Effect.Services<ReturnType<PlainSession["run"]>>, LanguageModel.LanguageModel>(true),
  // Making the Session runs the setups, registers the Tools once and opens its Transcript; what
  // the setups, policies and Commands need is needed here.
  exact<
    Effect.Error<typeof plainSession>,
    StoreError | ToolRegistrationError | TranscriptError | TranscriptSelectionError
  >(true),
  exact<Effect.Services<typeof plainSession>, Scope.Scope | Disk | Rules | Clock>(true),
  exact<
    PlainSession["commands"],
    ReadonlyArray<{
      readonly name: string;
      readonly description: string;
      readonly extension: string;
    }>
  >(true),
  exact<
    ReturnType<PlainSession["command"]>,
    Effect.Effect<Command.Result, CommandNotFoundError | CommandFailedError | SessionReleasedError>
  >(true),
  // Selecting a stored conversation changes nothing else about the Session.
  exact<typeof continued, typeof plainSession>(true),
  exact<Parameters<PlainSession["moveTo"]>, [position: EntryId | undefined]>(true),
  exact<
    Effect.Error<ReturnType<PlainSession["moveTo"]>>,
    | SessionBusyError
    | SessionReleasedError
    | TranscriptError
    | SessionSaveError
    | SessionFencedError
  >(true),
];
// @ts-expect-error A selection names one of create, latest or open.
const unknownSelection = Session.make(plain, { transcript: { resume: "/work" } });
// @ts-expect-error A selection names exactly one of them: a spread default cannot win over `open`.
const mixedSelection = Session.make(plain, { transcript: { create: "", open: "t0" } });
void [unknownSelection, mixedSelection];
type PlainRunError = Effect.Error<ReturnType<PlainSession["run"]>>;
// The error-mode Tool's failure reaches the program; the return-mode Tool's does not.
export const plainErrors = [
  exact<Extract<PlainRunError, Full>, Full>(true),
  exact<
    Extract<PlainRunError, SessionBusyError | SessionReleasedError | AiError.AiError>,
    SessionBusyError | SessionReleasedError | AiError.AiError
  >(true),
  // A commit can fail inside a Step or at the Turn's end.
  exact<
    Extract<PlainRunError, SessionSaveError | SessionFencedError>,
    SessionSaveError | SessionFencedError
  >(true),
];

// A custom program with its own input and result composes with `use` through `steps`.
const custom = Agent.make({
  use: [notes, web],
  // The Agent's own policy sees the merged Tools' typed calls.
  policy: (call) =>
    Effect.succeed(call.name === "add" && call.params.text.length > 100 ? "deny" : "allow"),
  program: (input: { readonly topic: string }, { loop }) =>
    Effect.gen(function* () {
      const turn = yield* Turn;
      const result = yield* loop;
      return { turn: turn.id, length: result.response.text.length + input.topic.length };
    }),
  text: {
    parse: (text) => Effect.succeed({ topic: text }),
    render: (result) => Effect.succeed(`${result.length}`),
  },
});
const customSession = Session.make(custom);
type CustomSession = Effect.Success<typeof customSession>;
export const customContracts = [
  exact<Parameters<CustomSession["run"]>[0], { readonly topic: string }>(true),
  exact<Effect.Success<ReturnType<CustomSession["run"]>>, { turn: TurnId; length: number }>(true),
  exact<Effect.Services<ReturnType<CustomSession["run"]>>, LanguageModel.LanguageModel>(true),
];

// Overriding an Agent's Instructions or limits through `make` keeps every type.
const overridden = Agent.make({ ...custom, instructions: "Be thorough." });
const bounded = Agent.make({ ...custom, limits: { generations: 4 } });
export const overrideContracts = [
  exact<typeof overridden, typeof custom>(true),
  exact<typeof bounded, typeof custom>(true),
];
// Agents that differ in their Extensions or program share an options record, each made by `make`.
const shared = { instructions: "Be brief.", limits: { generations: 4 } } as const;
const sharedDefault = Agent.make({ ...shared, use: [web] });
const sharedCustom = Agent.make({
  ...shared,
  use: [notes, web],
  program: (input: string, { loop }) => Effect.as(loop, input.length),
  text: { parse: Effect.succeed, render: (length) => Effect.succeed(`${length}`) },
});
export const sharedContracts = [
  exact<Agent.Use<typeof sharedDefault>, readonly [typeof web]>(true),
  exact<Agent.Use<typeof sharedCustom>, readonly [typeof notes, typeof web]>(true),
  exact<Agent.Result<typeof sharedCustom>, number>(true),
];

// A program that ignores `steps` is the ordinary function.
const ordinary = Agent.make({
  program: (input: string) => Effect.map(Store, () => input.length),
  text: { parse: Effect.succeed, render: (n) => Effect.succeed(`${n}`) },
});
const ordinarySession = Session.make(ordinary);
export const ordinaryContracts = [
  exact<Effect.Services<ReturnType<Effect.Success<typeof ordinarySession>["run"]>>, Store>(true),
  exact<Effect.Services<typeof ordinarySession>, Scope.Scope>(true),
  // The root Session.make returns its namespace's Session, with the Agent's input, result and error.
  exact<Effect.Success<typeof ordinarySession>, Session.Session<string, number, never, Store>>(
    true,
  ),
];

// Beside a program whose `steps` is un-annotated, text callbacks compile in two forms: their
// parameters left to be typed from the program, or annotated together with `steps`, whose type
// names the Agent's Extensions and what its policy needs.
const steppedInferred = Agent.make({
  program: (count: number, steps) => Effect.as(steps.loop, count + 1),
  text: {
    parse: (text) => Effect.succeed(Number(text)),
    render: (count) => Effect.succeed(`${count}`),
  },
});
const steppedAnnotated = Agent.make({
  program: (count: number, steps: Agent.AgentSteps<readonly [], never>) =>
    Effect.as(steps.loop, count + 1),
  text: {
    parse: (text: string) => Effect.succeed(Number(text)),
    render: (count: number) => Effect.succeed(`${count}`),
  },
});
const steppedWithTools = Agent.make({
  use: [web],
  policy: () => Effect.as(Rules, "allow" as const),
  program: (count: number, steps: Agent.AgentSteps<readonly [typeof web], Rules>) =>
    Effect.as(steps.loop, count + 1),
  text: {
    parse: (text: string) => Effect.succeed(Number(text)),
    render: (count: number) => Effect.succeed(`${count}`),
  },
});
export const steppedContracts = [
  exact<Agent.Input<typeof steppedInferred>, number>(true),
  exact<Agent.Result<typeof steppedInferred>, number>(true),
  exact<Agent.Input<typeof steppedAnnotated>, number>(true),
  exact<Agent.Result<typeof steppedAnnotated>, number>(true),
  exact<Agent.Input<typeof steppedWithTools>, number>(true),
  exact<Agent.Result<typeof steppedWithTools>, number>(true),
  exact<Agent.Use<typeof steppedWithTools>, readonly [typeof web]>(true),
  exact<Agent.PolicyServices<typeof steppedWithTools>, Rules>(true),
];

// A selection between two Agents runs either: its run fails with either program's error.
declare const flag: boolean;
const failsA = Agent.make({
  program: (input: string) => (input ? Effect.succeed(input) : Effect.fail("a" as const)),
});
const failsB = Agent.make({
  program: (input: string) => (input ? Effect.succeed(input) : Effect.fail("b" as const)),
});
const selectedSession = Session.make(flag ? failsA : failsB);
export const selectedContracts = [
  exact<
    Effect.Error<ReturnType<Effect.Success<typeof selectedSession>["run"]>>,
    "a" | "b" | SessionBusyError | SessionReleasedError | SessionSaveError | SessionFencedError
  >(true),
];

// A selection takes only what every Agent in it accepts.
const shouting = Agent.make({ program: (input: string) => Effect.succeed(input.toUpperCase()) });
// oxlint-disable-next-line typescript/no-explicit-any -- a program that accepts anything
const printing = Agent.make({ program: (input: any) => Effect.succeed(String(input)) });
export const selectedInput = Effect.map(Session.make(flag ? shouting : printing), (session) => [
  session.run("text"),
  // @ts-expect-error The shouting program takes only a string.
  session.run(false),
]);

// A selection between Agents whose programs fail with different classes fails with both.
class FailedA extends Data.TaggedError("FailedA")<{}> {}
class FailedB extends Data.TaggedError("FailedB")<{}> {}
const classedA = Agent.make({
  program: (input: string) => (input ? Effect.succeed(input) : Effect.fail(new FailedA())),
});
const classedB = Agent.make({
  program: (input: string) => (input ? Effect.succeed(input) : Effect.fail(new FailedB())),
});
const classedSession = Session.make(flag ? classedA : classedB);
export const classedContracts = [
  exact<
    Effect.Error<ReturnType<Effect.Success<typeof classedSession>["run"]>>,
    | FailedA
    | FailedB
    | SessionBusyError
    | SessionReleasedError
    | SessionSaveError
    | SessionFencedError
  >(true),
];

// A selection between Agents whose setups need different services needs both.
const stored = Agent.make({
  use: [Extension.make("stored", Effect.as(Store, {}))],
  program: (input: string) => Effect.succeed(input),
});
const timed = Agent.make({
  use: [Extension.make("timed", Effect.as(Clock, {}))],
  program: (input: string) => Effect.succeed(input),
});
const selectedStored = Session.make(flag ? stored : timed);
export const selectedServices = [
  exact<Effect.Services<typeof selectedStored>, Scope.Scope | Store | Clock>(true),
];

// A helper that forwards an Agent keeps its input and its Extensions' requirements.
const forward = <C extends Agent.Config>(agent: Agent.Agent<C>) => Session.make(agent);
class Db extends Context.Service<Db, string>()("fixture/Db") {}
const labelled = Agent.make({
  use: [
    Extension.make(
      "labelled",
      Effect.map(Db, (label) => ({ instructions: label })),
    ),
  ],
  program: (input: string) => Effect.succeed(input.toUpperCase()),
});
// @ts-expect-error The forwarded Agent's setup needs Db, which nothing provides.
export const forwardedMissing: Effect.Effect<unknown, unknown, never> = Effect.scoped(
  forward(labelled),
);
export const forwardedWrong = Effect.map(forward(labelled), (session) =>
  // @ts-expect-error The forwarded Agent's program takes only a string.
  session.run(false),
);
export const forwarded: Effect.Effect<unknown, unknown, never> = Effect.scoped(
  Effect.flatMap(forward(labelled), (session) => session.run("text")),
).pipe(Effect.provideService(Db, "label"));
// A helper generic in the Agent's whole type keeps it.
const open = <Ag extends Agent.Agent>(agent: Ag) => Session.make(agent);
const shoutingSession = Session.make(shouting);
export const openContracts = [
  exact<ReturnType<typeof open<typeof shouting>>, typeof shoutingSession>(true),
];

// @ts-expect-error A program whose result is not a string needs a text mapping.
Agent.make({ program: (input: string) => Effect.succeed(input.length) });

// @ts-expect-error The identity parses any text, so a program taking only some strings needs a mapping.
Agent.make({ program: (input: "yes" | "no") => Effect.succeed(input) });

// @ts-expect-error Without a program the errors and requirements are the default loop's, not none.
export const modelFree: Agent.Agent<Agent.DefaultConfig> = Agent.make({});

// @ts-expect-error Choosing the types explicitly does not drop the program they describe.
Agent.make<readonly [], never, string, string, never, never, never, never, never, never>({});

// An Agent's type is one record; each helper reads one of its facets.
const mapped = Agent.make({
  use: [web],
  policy: () => Effect.as(Rules, "allow" as const),
  program: (input: { readonly topic: string }) =>
    Effect.flatMap(Store, () =>
      input.topic === "" ? Effect.fail(new StoreError()) : Effect.succeed(input.topic.length),
    ),
  text: {
    parse: (text) =>
      Effect.flatMap(Disk, () =>
        text === "" ? Effect.fail(new Full()) : Effect.succeed({ topic: text }),
      ),
    render: (length) =>
      Effect.flatMap(Clock, () =>
        length < 0 ? Effect.fail(new StoreError()) : Effect.succeed(`${length}`),
      ),
  },
});
export const facetContracts = [
  exact<
    Agent.ConfigOf<typeof mapped>,
    {
      readonly input: { readonly topic: string };
      readonly result: number;
      readonly error: StoreError;
      readonly services: Store;
      readonly use: readonly [typeof web];
      readonly policyServices: Rules;
      readonly parseError: Full;
      readonly parseServices: Disk;
      readonly renderError: StoreError;
      readonly renderServices: Clock;
    }
  >(true),
  exact<Agent.Input<typeof mapped>, { readonly topic: string }>(true),
  exact<Agent.Result<typeof mapped>, number>(true),
  exact<Agent.Error<typeof mapped>, StoreError>(true),
  exact<Agent.Services<typeof mapped>, Store>(true),
  exact<Agent.Use<typeof mapped>, readonly [typeof web]>(true),
  exact<Agent.PolicyServices<typeof mapped>, Rules>(true),
  exact<Agent.ParseError<typeof mapped>, Full>(true),
  exact<Agent.ParseServices<typeof mapped>, Disk>(true),
  exact<Agent.RenderError<typeof mapped>, StoreError>(true),
  exact<Agent.RenderServices<typeof mapped>, Clock>(true),
  exact<
    Agent.Text<typeof mapped>,
    Agent.TextMapping<{ readonly topic: string }, number, Full, Disk, StoreError, Clock>
  >(true),
];
// Without a program the input and result are text, the errors and requirements the default
// loop's, and the text mapping the identity.
const textual = Agent.make({});
type DefaultLoop = Agent.AgentSteps<readonly [], never>["loop"];
export const defaultFacetContracts = [
  exact<Agent.Input<typeof textual>, string>(true),
  exact<Agent.Result<typeof textual>, string>(true),
  exact<Agent.Error<typeof textual>, Effect.Error<DefaultLoop>>(true),
  exact<Agent.Services<typeof textual>, Effect.Services<DefaultLoop>>(true),
  exact<Agent.Services<typeof textual>, LanguageModel.LanguageModel | Turn>(true),
  exact<Agent.Use<typeof textual>, readonly []>(true),
  exact<Agent.PolicyServices<typeof textual>, never>(true),
  exact<
    Agent.Text<typeof textual>,
    Agent.TextMapping<string, string, never, never, TextMappingError, never>
  >(true),
];
// `Agent.Agent` without an argument is a text Agent that needs nothing, such as one whose program
// echoes its input.
export const echo: Agent.Agent = Agent.make({ program: (input: string) => Effect.succeed(input) });
export const bareContracts = [
  exact<Agent.Agent, Agent.Agent<Agent.DefaultConfig>>(true),
  exact<Agent.ConfigOf<Agent.Agent>, Agent.DefaultConfig>(true),
];
// Every Agent is an `Agent.Any`: one without a program, one with its own, one whose policy over
// its Tools needs a service, and one mapping text to an input that is not a string.
export const anyAgents: ReadonlyArray<Agent.Any> = [textual, ordinary, custom, mapped];
// Nothing is known to be accepted by an erased Agent's program, and anything may come out of it.
declare const erasedAgent: Agent.Any;
const erasedSession = Session.make(erasedAgent);
type ErasedRun = Effect.Success<typeof erasedSession>["run"];
export const erasedContracts = [
  exact<Parameters<ErasedRun>[0], never>(true),
  exact<Effect.Success<ReturnType<ErasedRun>>, unknown>(true),
  exact<Effect.Error<ReturnType<ErasedRun>>, unknown>(true),
  exact<Effect.Services<ReturnType<ErasedRun>>, unknown>(true),
  exact<Agent.Input<Agent.Any>, never>(true),
  exact<Agent.Result<Agent.Any>, unknown>(true),
  exact<Agent.Services<Agent.Any>, unknown>(true),
  exact<
    Agent.Text<Agent.Any>,
    Agent.TextMapping<unknown, never, unknown, unknown, unknown, unknown>
  >(true),
];
// A text mapping runs the other way round: its parser produces the input and its renderer
// consumes the result. So a carrier written by hand with a wider record holds the Agent only while
// its renderer accepts no more than the Agent's does, and its mapping's parser produces the wider
// input.
const numeric = Agent.make({
  program: (count: number) => Effect.succeed(count),
  text: {
    parse: (text) => Effect.succeed(Number(text)),
    render: (count) => Effect.succeed(count.toFixed()),
  },
});
type Widened = Omit<Agent.DefaultConfig, "input" | "result"> & {
  readonly input: unknown;
  readonly result: unknown;
};
// @ts-expect-error The Agent's renderer accepts a number, not anything.
export const overWidened: Agent.Variance<never, unknown, Widened> = numeric;
export const widened: Agent.Variance<never, never, Widened> = numeric;
export const rendering: Agent.Variance<never, number, Widened> = numeric;
export const widenedContracts = [
  exact<Agent.Text<typeof numeric>, Agent.TextMapping<number, number, never, never, never, never>>(
    true,
  ),
  exact<
    Agent.Text<typeof widened>,
    Agent.TextMapping<unknown, never, never, never, TextMappingError, never>
  >(true),
  exact<
    Agent.Text<typeof rendering>,
    Agent.TextMapping<unknown, number, never, never, TextMappingError, never>
  >(true),
  exact<Agent.Input<typeof widened>, never>(true),
  exact<Agent.Result<typeof widened>, unknown>(true),
];
// An erased Extension's setup may need anything and fail with anything, and so may the setups of
// an erased Agent's Extensions.
declare const erasedExtension: Extension.Any;
const erasedUsing = Agent.make({
  use: [erasedExtension],
  program: (input: string) => Effect.succeed(input),
});
const erasedUse = Session.make(erasedUsing);
// @ts-expect-error An erased Extension's setup may need more than the Scope.
export const erasedUseScoped: Effect.Effect<unknown, unknown, Scope.Scope> = erasedUse;
export const erasedUseContracts = [
  exact<Effect.Error<typeof erasedUse>, unknown>(true),
  exact<Effect.Services<typeof erasedUse>, unknown>(true),
  exact<Effect.Error<typeof erasedSession>, unknown>(true),
  exact<Effect.Services<typeof erasedSession>, unknown>(true),
];
// What the setups of an Agent's Extensions fail with and need: of one Agent, of an Agent without
// Extensions, of a selection, and anything where an Extension or the Agent is erased.
export const setupFacetContracts = [
  exact<Agent.SetupError<typeof plain>, StoreError>(true),
  exact<Agent.SetupServices<typeof plain>, Disk | Rules | Clock>(true),
  exact<Agent.SetupError<typeof textual>, never>(true),
  exact<Agent.SetupServices<typeof textual>, never>(true),
  exact<Agent.SetupError<typeof plain | typeof stored>, StoreError>(true),
  exact<Agent.SetupServices<typeof stored | typeof timed>, Store | Clock>(true),
  exact<Agent.SetupError<typeof erasedUsing>, unknown>(true),
  exact<Agent.SetupServices<typeof erasedUsing>, unknown>(true),
  exact<Agent.SetupError<Agent.Any>, unknown>(true),
  exact<Agent.SetupServices<Agent.Any>, unknown>(true),
];
// A helper generic in any Agent keeps the Agent's own type.
const openAny = <Ag extends Agent.Any>(agent: Ag) => Session.make(agent);
export const openAnyContracts = [
  exact<ReturnType<typeof openAny<typeof shouting>>, typeof shoutingSession>(true),
  exact<ReturnType<typeof openAny<typeof custom>>, typeof customSession>(true),
];
// @ts-expect-error A record names every facet.
export type Incomplete = Agent.Agent<{ readonly input: string }>;

Agent.make({
  program: (input: string) => Effect.succeed(input.length),
  // @ts-expect-error The renderer receives the program's result.
  text: { parse: Effect.succeed, render: (result: string) => Effect.succeed(result) },
});

Agent.make({
  use: [notes],
  // @ts-expect-error The Agent's policy sees only the merged Tools' parameters.
  policy: (call) => Effect.succeed(call.params.url === "" ? "deny" : "allow"),
});

Agent.make({
  // The Tools a setup returns reach the Agent's policy typed.
  use: [notes],
  policy: (call) => Effect.succeed(call.params.text === "" ? "deny" : "allow"),
});

Agent.make({
  use: [notes],
  // @ts-expect-error An Agent policy must handle its own typed failures.
  policy: () => Effect.fail("offline"),
});

Extension.make("failing-policy", {
  // @ts-expect-error An Extension policy must handle its own typed failures.
  policy: () => Effect.fail("offline"),
});

// @ts-expect-error Handlers are checked against the Toolkit.
Extension.make("typo", {
  tools: Toolkit.make(Add),
  handlers: { add: ({ url }: { url: string }) => Effect.succeed(url) },
});

Extension.make(
  "typo",
  // @ts-expect-error Handlers a setup returns are checked against its Toolkit.
  Effect.succeed({
    tools: Toolkit.make(Add),
    handlers: { add: ({ url }: { url: string }) => Effect.succeed(url) },
  }),
);

// @ts-expect-error The handlers bind every Tool of the Toolkit.
Extension.make("missing", {
  tools: Toolkit.make(Add),
  handlers: {},
});

// @ts-expect-error Tools come with their handlers.
Extension.make("one-sided", { tools: Toolkit.make(Add) });

// @ts-expect-error Handlers come with their Tools.
Extension.make("one-sided", { handlers: {} });

Extension.make(
  "missing",
  // @ts-expect-error A setup's handlers bind every Tool of its Toolkit.
  Effect.succeed({ tools: Toolkit.make(Add), handlers: {} }),
);

// A setup may need the Model; making the Session then needs it, and `run` still needs its own.
const planner = Extension.make("planner", Effect.as(LanguageModel.LanguageModel, {}));
const plannerSession = Session.make(Agent.make({ use: [planner] }));
export const modelContracts = [
  exact<Effect.Services<typeof plannerSession>, Scope.Scope | LanguageModel.LanguageModel>(true),
  exact<
    Effect.Services<ReturnType<Effect.Success<typeof plannerSession>["run"]>>,
    LanguageModel.LanguageModel
  >(true),
];

// Limits are optional, and one bound may be given alone.
const unlimited = Agent.make({});
export const oneBound = Agent.make({ limits: { generations: 1 } });
exact<typeof oneBound, typeof unlimited>(true);

// The root Session.make takes only an Agent; a Session without one is the kernel's.
const kernelOptions = { limits: { generations: 1, dispatches: 1 } } as const;
// @ts-expect-error Session options are not an Agent.
export const notAnAgent = Session.make(kernelOptions);

// Only the constructors make an Agent, an Extension or a Command: a record of the same fields is
// none of them, so no run-time check is needed.
const run = () => Effect.succeed(Command.reply(""));
// @ts-expect-error An Extension is one `Extension.make` returned.
Agent.make({ use: [{ name: "notes", parts: {} }] });
// @ts-expect-error A Command is one `Command.make` returned.
Extension.make("notes", { commands: [{ name: "todos", description: "Show", run }] });
// @ts-expect-error An Agent is one `Agent.make` returned.
export const unbranded = Session.make({ program: (input: string) => Effect.succeed(input) });
// @ts-expect-error `instruction` is not an option of an Agent.
Agent.make({ instruction: "Be brief." });
// @ts-expect-error A Command's `run` is a function.
Command.make("todos", { description: "Show", run: "x" });

// The Tool path, end to end. A handler receives its Tool's decoded parameters and returns its
// success type.
Extension.make("params", {
  tools: NotesKit,
  // @ts-expect-error A handler's parameters have only the Tool's fields.
  handlers: { add: (params) => Effect.succeed(params.url) },
});
// @ts-expect-error A handler returns its Tool's success type.
Extension.make("result", {
  tools: NotesKit,
  handlers: { add: () => Effect.succeed(5) },
});
Extension.make("extra", {
  tools: NotesKit,
  // @ts-expect-error A handler map written in the record names only its Tools.
  handlers: { add: ({ text }) => Effect.succeed(text), extra: () => Effect.succeed("") },
});
// One built apart, by `Kit.of` or in a variable, may hold a handler for no Tool, which is never
// registered: only the Toolkit's Tools are bound.
export const extraHandler = Extension.make("extra", {
  tools: NotesKit,
  handlers: NotesKit.of({
    add: ({ text }) => Effect.succeed(text),
    extra: () => Effect.succeed(""),
  }),
});

// The Agent's policy sees each call typed by its own Tool once the name narrows it.
const both = Extension.make("both", {
  tools: Toolkit.make(Add, Fetch),
  handlers: { add: ({ text }) => Effect.succeed(text), fetch: ({ url }) => Effect.succeed(url) },
});
Agent.make({
  use: [both],
  policy: (call) => {
    if (call.name === "add") {
      exact<typeof call.params, { readonly text: string }>(true);
      // @ts-expect-error After narrowing to `add`, no other Tool's field is there.
      return Effect.succeed(call.params.url === "" ? "deny" : "allow");
    }
    exact<typeof call.params, { readonly url: string }>(true);
    return Effect.succeed({ ask: call.params.url });
  },
});

// A record's policy infers `call` and keeps its decisions without `as const`, reasons included.
Extension.make("inferred", {
  policy: (call) => {
    exact<typeof call, Extension.ToolCall>(true);
    return Effect.succeed(call.name === "add" ? "allow" : { deny: `${call.name} is not allowed` });
  },
});

// A setup's record: a policy alone infers `call`, and with Tools an annotated `call` keeps its
// decisions without `as const`, as does `satisfies` with the Extension's `Parts`.
export const setupPolicy = Extension.make(
  "setup-policy",
  Effect.gen(function* () {
    const rules = yield* Rules;
    return {
      policy: (call) => Effect.succeed(rules.strict && call.name !== "add" ? "ask" : "allow"),
    };
  }),
);
export const setupAnnotated = Extension.make(
  "setup-annotated",
  Effect.gen(function* () {
    const disk = yield* Disk;
    return {
      tools: NotesKit,
      handlers: NotesKit.of({ add: ({ text }) => Effect.succeed(`${disk.path}${text}`) }),
      policy: (call: Extension.ToolCall) =>
        Effect.map(Rules, (rules) => (rules.strict && call.name !== "add" ? "ask" : "allow")),
    };
  }),
);
export const setupSatisfies = Extension.make(
  "setup-satisfies",
  Effect.gen(function* () {
    const disk = yield* Disk;
    return {
      tools: NotesKit,
      handlers: NotesKit.of({ add: ({ text }) => Effect.succeed(`${disk.path}${text}`) }),
      policy: (call) =>
        Effect.map(Rules, (rules) => (rules.strict && call.name !== "add" ? "ask" : "allow")),
    } satisfies Extension.Parts<Toolkit.Tools<typeof NotesKit>, Rules>;
  }),
);
export const setupContracts = [
  exact<typeof setupPolicy, Extension.Extension<{}, never, Rules>>(true),
  exact<
    typeof setupAnnotated,
    Extension.Extension<{ readonly add: typeof Add }, never, Disk | Rules>
  >(true),
  exact<typeof setupSatisfies, typeof setupAnnotated>(true),
];
// A setup's record infers like the record form: a policy beside Tools or Commands needs no
// annotation, and its decisions and reasons need no `as const`.
export const setupNatural = Extension.make(
  "setup-natural",
  Effect.gen(function* () {
    const disk = yield* Disk;
    return {
      tools: NotesKit,
      handlers: NotesKit.of({ add: ({ text }) => Effect.succeed(`${disk.path}${text}`) }),
      policy: (call) => Effect.succeed(call.name === "add" ? "allow" : { deny: "Only add." }),
    };
  }),
);
export const setupCommands = Extension.make(
  "setup-commands",
  Effect.sync(() => ({
    policy: (call) => Effect.succeed(call.name === "add" ? "ask" : "allow"),
    commands: [
      Command.make("todos", {
        description: "Show the todo list",
        run: () => Effect.succeed(Command.reply("none")),
      }),
    ],
  })),
);
export const setupNaturalContracts = [
  exact<typeof setupNatural, Extension.Extension<{ readonly add: typeof Add }, never, Disk>>(true),
  exact<typeof setupCommands, Extension.Extension<{}, never, never>>(true),
];
// A setup's handler map written without `toolkit.of` is refused: its parameters are not typed.
Extension.make(
  "setup-bare-handlers",
  Effect.sync(() => ({
    tools: NotesKit,
    // @ts-expect-error Binding element 'text' implicitly has an 'any' type.
    handlers: { add: ({ text }) => Effect.succeed(text) },
  })),
);
