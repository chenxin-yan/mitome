import { Context, Effect, Exit, Fiber, Layer, Option, Predicate, Schema, Scope } from "effect";
import { LanguageModel } from "effect/ai";
import { Approver } from "../session/approver.js";
import type {
  InteractionError,
  SessionBusyError,
  SessionFencedError,
  SessionReleasedError,
  SessionSaveError,
  SignInError,
  StepProtocolError,
  ToolRegistrationError,
  TranscriptError,
} from "../session/errors.js";
import type { Interaction } from "../session/interaction.js";
import { model as providerModel } from "../session/provider.js";
import type {
  CredentialStatus,
  QualifiedModelId,
  Method,
  SignInMethod,
} from "../session/provider.js";
import type * as Provider from "../session/provider.js";
import type { EntryId } from "../session/ids.js";
import type { Session as KernelSession } from "../session/session.js";
import type { Turn } from "../session/turn.js";
import type * as Agent from "./agent.js";
import type { TextMapping } from "./agent.js";
import type { Result } from "./command.js";
import {
  MitomeClosedError,
  ModelSelectionError,
  SignInMethodError,
  TextMappingError,
} from "./errors.js";
import type {
  CommandFailedError,
  CommandNotFoundError,
  TranscriptSelectionError,
} from "./errors.js";
import type * as Extension from "./extension.js";
import { QualifiedModelIdSchema } from "./internal.js";
import type { AnyOptions } from "./internal.js";
import { agentSession } from "./run.js";
import type { make as makeSession, Session, SessionOptions } from "./session.js";
import { Transcripts } from "./transcripts.js";

/** The services a provisioned Model binding supplies to an Agent's program. */
type ModelServices = LanguageModel.LanguageModel;

/**
 * Model services are available only from a non-empty Provider tuple; a widened array, or a union
 * with an empty tuple, may be empty.
 */
type ModelServicesOf<Providers extends ReadonlyArray<Provider.Any>> = [Providers] extends [
  readonly [Provider.Any, ...ReadonlyArray<Provider.Any>],
]
  ? ModelServices
  : never;

type ProvisionErrorOf<P> =
  P extends Provider.Provider<string, ReadonlyArray<string>, infer E, infer _R> ? E : never;

/** A Layer that requires nothing, whatever it provides or fails with. */
type ClosedLayer = Layer.Layer<never, unknown, never>;

/** What `provide` accepts: one Layer, or a non-empty list of independent ones. */
type Provided = ClosedLayer | readonly [ClosedLayer, ...ReadonlyArray<ClosedLayer>];

type ProvidedLayer<Provide> = Provide extends ReadonlyArray<infer L> ? L : Provide;

/** What a Layer certainly builds; for a choice of Layers, only what each of them builds. */
type LayerServices<L> = [L] extends [Layer.Layer<infer ROut, infer _E, infer _R>] ? ROut : never;

/** What a list certainly builds: the Layers in its required positions, not an open stretch's. */
type ListServices<P> = P extends readonly [infer L, ...infer Rest]
  ? LayerServices<L> | ListServices<Rest>
  : P extends readonly [...infer Init, infer L]
    ? ListServices<Init> | LayerServices<L>
    : never;

type LayerError<L> = L extends Layer.Layer<infer _ROut, infer E, infer _R> ? E : never;

/** What one given `provide`, a Layer or a list, certainly builds. */
type GivenServices<Provide> =
  // oxlint-disable-next-line typescript/no-restricted-types -- this tests only for a list; ListServices infers each Layer from Provide
  Provide extends ReadonlyArray<unknown> ? ListServices<Provide> : LayerServices<Provide>;

/**
 * What the Configuration's `provide` certainly supplies. Where its type is a choice, such as a
 * Layer or a list depending on a flag, only what every choice builds: a parameter position infers
 * the intersection of the choices.
 */
type ProvidedServices<Provide> = [Provide] extends [never]
  ? never
  : (Provide extends unknown ? (services: GivenServices<Provide>) => void : never) extends (
        services: infer Services,
      ) => void
    ? Services
    : never;

/**
 * What the Configuration's `provide` supplies, when `Keys`, its fields, name one. A Layer written in
 * place with a data-first Effect constructor, `Layer.succeed(tag, value)`, is typed only after the
 * constraints were first checked with `Provide` at its default: there anything counts as provided,
 * and the final check, with the Layers typed, is exact.
 */
type Supplied<Keys, Provide> = "provide" extends Keys
  ? [Provided] extends [Provide]
    ? // oxlint-disable-next-line typescript/no-explicit-any -- until `Provide` is inferred, anything counts as provided, as described above
      any
    : ProvidedServices<Provide>
  : never;

/**
 * The widest record of an Agent whose requirements the Configuration closes: the program may need
 * the provided services, its Turn and Turn Scope, and (with a non-empty Provider tuple) the Model;
 * the Extensions the provided services and the Model; the text mapping the provided services.
 */
type SuppliedConfig<Keys, Provide, Providers extends ReadonlyArray<Provider.Any>> = {
  readonly input: unknown;
  readonly result: unknown;
  readonly error: unknown;
  readonly services: Supplied<Keys, Provide> | Turn | Scope.Scope | ModelServicesOf<Providers>;
  readonly use: ReadonlyArray<
    // oxlint-disable-next-line typescript/no-explicit-any -- any Extension's Tools, which its handlers make invariant
    Extension.Extension<any, unknown, Supplied<Keys, Provide> | ModelServicesOf<Providers>>
  >;
  readonly policyServices: unknown;
  readonly parseError: unknown;
  readonly parseServices: Exclude<Supplied<Keys, Provide>, Scope.Scope>;
  readonly renderError: unknown;
  readonly renderServices: Exclude<Supplied<Keys, Provide>, Scope.Scope>;
};

/** How building the Configuration's `provide` can fail. */
type ProvidedError<Provide> = [Provided] extends [Provide]
  ? never
  : LayerError<ProvidedLayer<Provide>>;

/** One Provider's credential, as `credentials` reports it, with the methods to sign in by. */
export type ProviderCredential = CredentialStatus & {
  readonly id: string;
  readonly methods: ReadonlyArray<Method>;
};

/** How one acquisition selects its Model. */
export interface AcquireOptions {
  /** Restricts the configured Model to this Provider. */
  readonly provider?: string | undefined;
  /** An explicit Qualified Model id, provisioned instead of the configured Model. */
  readonly model?: string | undefined;
  /**
   * Runs once when shutdown begins, after admission closed and before any cancellation or release,
   * including the unwind of a failed startup. An embedding can start its own deadline here; the
   * instance still waits for all cleanup, and still releases everything if this fails. A native
   * Layer that fails while building rolls back its own resources before shutdown can begin, so that
   * rollback runs before this notification.
   */
  readonly onShutdown?: Effect.Effect<void> | undefined;
}

/** A fresh Session owned by an acquired Configuration, running its Agent. */
export interface InstanceSession<Input, A, E> extends Pick<
  KernelSession<SessionSaveError | SessionFencedError>,
  "transcript" | "history" | "position" | "tree" | "turns"
> {
  /** The Commands of the Agent's Extensions, in `use` order. */
  readonly commands: Session<Input, A, E, never>["commands"];
  /** Runs a Command as `Session.command` does; refused once shutdown has begun. */
  readonly command: (
    name: string,
    input: string,
  ) => Effect.Effect<
    Result,
    CommandNotFoundError | CommandFailedError | SessionReleasedError | MitomeClosedError
  >;
  /** Runs the Agent for `input` as one Turn of this Session, with the shared services bound. */
  readonly run: (
    input: Input,
  ) => Effect.Effect<
    A,
    | E
    | SessionBusyError
    | SessionReleasedError
    | SessionSaveError
    | SessionFencedError
    | MitomeClosedError
  >;
  /** Moves the position as `Session.moveTo` does; refused once shutdown has begun. */
  readonly moveTo: (
    position: EntryId | undefined,
  ) => Effect.Effect<
    void,
    | SessionBusyError
    | SessionReleasedError
    | TranscriptError
    | SessionSaveError
    | SessionFencedError
    | MitomeClosedError
  >;
  /**
   * Releases this Session, draining an active Turn; shared services stay live. Every caller, and
   * instance shutdown, waits for the same drain.
   */
  readonly close: Effect.Effect<void>;
}

/**
 * A Configuration whose shared services and Model binding were acquired once. Its Sessions stay
 * live, idle or observed, until closed explicitly or by shutdown. `ES` is how building a Session's
 * Extensions can fail.
 */
export interface Instance<Input, A, E, ROut, ES = never> {
  /**
   * Allocates a fresh instance-owned Session, building its Agent's Extensions, in the conversation
   * `options` selects from the `Transcripts` the shared services provide, as `Session.make(agent,
   * options)` does.
   */
  readonly session: (
    options?: SessionOptions,
  ) => Effect.Effect<
    InstanceSession<Input, A, E>,
    MitomeClosedError | ES | TranscriptError | TranscriptSelectionError
  >;
  /**
   * Runs `effect` with the shared services bound, outside any Turn, as work the instance owns:
   * shutdown interrupts and awaits it before releasing those services.
   */
  readonly provide: <X, EX>(
    effect: Effect.Effect<X, EX, ROut>,
  ) => Effect.Effect<X, EX | MitomeClosedError>;
  /**
   * Closes admission, interrupts owned work (active Turns, provided work) together, waits for all
   * of it to finish and only then releases the Model binding and shared services. Idempotent:
   * every call waits for the same shutdown, however long cleanup takes.
   */
  readonly shutdown: Effect.Effect<void>;
}

/** What `Mitome.make` accepts. */
export interface ConfigurationOptions<Ag, Providers extends ReadonlyArray<Provider.Any>, Provide> {
  readonly agent: Ag;
  /**
   * Shared services: one Layer, or a non-empty list of independent Layers, each requiring nothing,
   * built once per acquisition and released at its shutdown.
   */
  readonly provide?: Provide;
  readonly providers?: Providers;
  /** The Model provisioned when no explicit Model is selected. */
  readonly model?: NoInfer<QualifiedModelId<Providers[number]>>;
}

/**
 * An acquired Configuration whose Sessions run an Agent: one instance for a selection of Agents,
 * its Sessions typed as `Session.make` types them.
 */
type AgentInstance<Ag, ROut> = [Ag] extends [Agent.Any]
  ? Instance<
      Parameters<Effect.Success<ReturnType<typeof makeSession<Ag>>>["run"]>[0],
      Agent.Result<Ag>,
      Agent.Error<Ag>,
      ROut,
      Agent.SetupError<Ag> | ToolRegistrationError
    >
  : never;

/**
 * A Configuration: the Agent with the Providers, Model and shared services it runs with, plus the
 * resolved text mapping, acquisition, and its Providers' credentials and sign-ins.
 */
export interface Configuration<
  Ag,
  Providers extends ReadonlyArray<Provider.Any>,
  Provide,
> extends ConfigurationOptions<Ag, Providers, Provide> {
  /**
   * The Agent's text mapping, or the identity: text in, a string result out, and any other result a
   * `TextMappingError`.
   */
  readonly text: Agent.Text<Ag>;
  /**
   * Validates the selection, then builds the shared services and provisions the selected Model. A
   * failure at any point releases what was acquired. The enclosing Scope owns the instance;
   * closing it shuts the instance down.
   */
  readonly acquire: (options?: AcquireOptions) => Effect.Effect<
    // Not the Scope: acquisition withholds it, so a Turn and provided work get their own.
    AgentInstance<Ag, Exclude<ProvidedServices<Provide>, Scope.Scope>>,
    | ProvidedError<Provide>
    | ProvisionErrorOf<Providers[number]>
    | StepProtocolError
    | ModelSelectionError,
    Scope.Scope
  >;
  /**
   * Each Provider's credential, in `providers` order, read with the Configuration's shared
   * services, so a `ConfigProvider` it provides is where a named API key is looked up first.
   * Failing to build those services is a defect.
   */
  readonly credentials: Effect.Effect<ReadonlyArray<ProviderCredential>>;
  /**
   * Signs in to the Provider by `method`, which may be left out when it has one, talking to the
   * person through the Host's `Interaction`. Fails with `SignInMethodError` for a method it does
   * not have, with `SignInError` when signing in does not complete, and with `InteractionError`
   * when the Host cannot talk to the person.
   */
  readonly signIn: (
    provider: Providers[number]["id"],
    method?: Method,
  ) => Effect.Effect<void, SignInError | SignInMethodError | InteractionError, Interaction>;
  /**
   * Removes what signing in to the Provider by `method` kept. Only a method with its own `signOut`
   * may be named, and it may be left out when the Provider has one.
   */
  readonly signOut: (
    provider: Providers[number]["id"],
    method?: Method,
  ) => Effect.Effect<void, SignInError | SignInMethodError>;
}

type Candidate = { readonly provider: Provider.Any; readonly modelId: string };

/** Fails a Model selection, saying why. */
const selectionFailure = (detail: string) => Effect.fail(new ModelSelectionError({ detail }));

/** The Model one acquisition provisions, if any. A catalog never supplies one. */
const candidate = Effect.fnUntraced(function* (
  providers: ReadonlyArray<Provider.Any>,
  configured: QualifiedModelId<Provider.Any> | undefined,
  selection: AcquireOptions,
): Effect.fn.Return<Candidate | undefined, ModelSelectionError> {
  const declared = providers.map(({ id }) => id).join(", ") || "none";
  const find = (id: string) => providers.find((provider) => provider.id === id);
  if (selection.provider !== undefined && find(selection.provider) === undefined) {
    return yield* selectionFailure(
      `unknown Provider "${selection.provider}" (declared: ${declared})`,
    );
  }
  if (selection.model !== undefined) {
    const parsed = Option.getOrUndefined(
      Schema.decodeUnknownOption(QualifiedModelIdSchema)(selection.model),
    );
    if (parsed === undefined) {
      return yield* selectionFailure(
        `"${selection.model}" is not a Qualified Model id (provider/model)`,
      );
    }
    const [providerId, , modelId] = parsed;
    if (selection.provider !== undefined && providerId !== selection.provider) {
      return yield* selectionFailure(
        `Model "${selection.model}" does not belong to Provider "${selection.provider}"`,
      );
    }
    const provider = find(providerId);
    if (provider === undefined) {
      return yield* selectionFailure(`unknown Provider "${providerId}" (declared: ${declared})`);
    }
    return { provider, modelId };
  }
  const parsed =
    configured === undefined
      ? undefined
      : Option.getOrUndefined(Schema.decodeOption(QualifiedModelIdSchema)(configured));
  // The type lets an empty Model part through (`provider/`), so a configured id can still fail here.
  if (configured !== undefined && parsed === undefined) {
    return yield* selectionFailure(
      `the configured Model "${configured}" is not a Qualified Model id (provider/model)`,
    );
  }
  const provider = parsed && find(parsed[0]);
  // A Provider list that is not a tuple (a filtered array) can lack the Provider the type promised.
  if (parsed !== undefined && provider === undefined) {
    return yield* selectionFailure(
      `the configured Model "${configured}" names no declared Provider (declared: ${declared})`,
    );
  }
  if (providers.length === 0) {
    return undefined;
  }
  if (parsed === undefined || provider === undefined) {
    return yield* selectionFailure("the Configuration sets no Model; select a Qualified Model id");
  }
  if ((selection.provider ?? provider.id) !== provider.id) {
    return yield* selectionFailure(
      `the Configuration sets no Model of Provider "${selection.provider}"; select a Qualified Model id`,
    );
  }
  return { provider, modelId: parsed[2] };
});

/** The Configuration as `acquire` uses it, after `Mitome.make` checked its types. */
interface ErasedOptions {
  readonly agent: AnyOptions;
  readonly provide?: Provided;
  readonly providers?: ReadonlyArray<Provider.Any>;
  readonly model?: QualifiedModelId<Provider.Any>;
}

type ErasedInstance = Instance<unknown, unknown, unknown, unknown, unknown>;

/** The Configuration's shared services as one Layer, which is empty without `provide`. */
const providedLayer = (provide: Provided | undefined) => {
  const [first, ...rest] = [provide ?? []].flat();
  // SAFETY: what the Configuration provides, and nothing without `provide`: `Mitome.make` already
  // checked that whatever runs with these services requires nothing else of them.
  return (first === undefined ? Layer.empty : Layer.mergeAll(first, ...rest)) as Layer.Layer<
    unknown,
    unknown
  >;
};

/**
 * Runs `effect` once, on its own fiber, and lets every caller await that run: interrupting a caller
 * neither cancels nor restarts it (`Effect.cached` alone restarts work its callers abandoned).
 * Obtaining the handle, after `before` in the same step, is uninterruptible, so a caller cannot
 * leave between the fork and its publication and let a later caller fork the work again, nor after
 * `before` without launching the work; only the wait is interruptible.
 */
const once = <A, E>(effect: Effect.Effect<A, E>, before: Effect.Effect<void> = Effect.void) =>
  Effect.map(Effect.cached(Effect.forkDetach(effect)), (run) =>
    Effect.flatMap(Effect.uninterruptible(Effect.andThen(before, run)), Fiber.join),
  );

const acquire = Effect.fnUntraced(function* (options: ErasedOptions, selection: AcquireOptions) {
  const selected = yield* candidate(options.providers ?? [], options.model, selection);
  let admitting = true;
  // A failed startup closes with its failure, so exit-aware releases can roll back.
  let closing: Exit.Exit<unknown, unknown> = Exit.void;
  // The shared services are built into `resources` first, so they are released last.
  const { resources, shutdown } = yield* Effect.acquireRelease(
    Effect.gen(function* () {
      const resources = yield* Scope.make();
      // Admission closes in the caller, in the step that launches the shared work.
      const shutdown = yield* once(
        // A failing or interrupted notification must not skip releasing what is owned.
        Effect.ensuring(
          selection.onShutdown ?? Effect.void,
          Effect.suspend(() => Scope.close(resources, closing)),
        ),
        Effect.sync(() => void (admitting = false)),
      );
      return { resources, shutdown };
    }),
    ({ shutdown }) => shutdown,
  );
  const admit = Effect.suspend(() =>
    admitting ? Effect.void : Effect.fail(new MitomeClosedError()),
  );

  return yield* Effect.gen(function* () {
    const layer = yield* Layer.buildWithScope(providedLayer(options.provide), resources);
    const model =
      selected === undefined
        ? Context.empty()
        : yield* Layer.buildWithScope(
            providerModel(selected.provider, selected.modelId),
            resources,
          ).pipe(Effect.provideContext(layer));
    // Never bind the acquisition Scope: each Turn must keep the Scope its Session supplies. Nor an
    // Approver: whoever runs the Turn supplies it.
    const services = Context.omit(Scope.Scope, Approver)(Context.merge(layer, model));
    // Only the Configuration decides where its conversations are kept: without a store of its own
    // its Sessions stay in memory, whatever the caller of `session` provides.
    const transcripts = Context.get(services, Transcripts);
    // The layer may supply the Model itself, so only what was built can tell the default program
    // has none; failing here releases it before any Turn.
    if (
      options.agent.program === undefined &&
      Context.getOrUndefined(services, LanguageModel.LanguageModel) === undefined
    ) {
      return yield* new ModelSelectionError({
        detail: "the Configuration provides no Model, and the Agent's default program needs one",
      });
    }
    // Owned work closes in parallel, so one stuck Turn does not delay cancelling the rest.
    const work = yield* Scope.fork(resources, "parallel");

    const instance: ErasedInstance = {
      session: (selection) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            yield* admit;
            // Closing a forked Scope detaches it from its parent before its finalizers finish, so
            // the Session's Scope stays unattached and `work` holds a finalizer awaiting the one
            // shared close until it completes: shutdown then still drains a Session being closed.
            const scope = yield* Scope.make();
            const holder = yield* Scope.fork(work);
            const drain = yield* once(Scope.close(scope, Exit.void));
            yield* Scope.addFinalizer(holder, drain);
            // Releasing the holder is part of the shared work, so a caller that leaves cannot skip it.
            const close = yield* once(Effect.andThen(drain, Scope.close(holder, Exit.void)));
            // Construction runs Extension code, so it is work the instance owns: shutdown and the
            // caller can cancel it, and shutdown awaits it before releasing the shared services.
            // Forked into `holder` after `drain`, so it is cancelled before its Scope drains.
            const fiber = yield* Effect.forkIn(
              agentSession(options.agent, selection).pipe(
                Effect.provideService(Transcripts, transcripts),
                Effect.provideContext(services),
                Scope.provide(scope),
              ),
              holder,
            );
            const session = yield* restore(Fiber.join(fiber)).pipe(
              Effect.ensuring(Fiber.interrupt(fiber)),
              Effect.onError(() => close),
            );
            return {
              run: (input) =>
                Effect.andThen(admit, session.run(input).pipe(Effect.provideContext(services))),
              transcript: session.transcript,
              history: session.history,
              position: session.position,
              moveTo: (position) => Effect.andThen(admit, session.moveTo(position)),
              tree: session.tree,
              turns: session.turns,
              commands: session.commands,
              command: (name, input) => Effect.andThen(admit, session.command(name, input)),
              close,
            };
          }),
        ),
      provide: (effect) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            yield* admit;
            const fiber = yield* Effect.forkIn(effect.pipe(Effect.provideContext(services)), work);
            return yield* restore(Fiber.join(fiber)).pipe(Effect.ensuring(Fiber.interrupt(fiber)));
          }),
        ),
      shutdown,
    };
    return instance;
  }).pipe(
    Effect.onError((cause) =>
      Effect.suspend(() => {
        closing = Exit.failCause(cause);
        return shutdown;
      }),
    ),
  );
});

const identityText: TextMapping<string, unknown, never, never, TextMappingError> = {
  parse: Effect.succeed,
  render: (result) =>
    Predicate.isString(result)
      ? Effect.succeed(result)
      : Effect.fail(
          new TextMappingError({
            detail: "the Agent's result is not a string; give the Agent a text mapping",
          }),
        ),
};

/** The method named, or the only one, of the Provider's `named`. */
const signingIn = <M extends { readonly name: Method }>(
  id: string,
  named: ReadonlyArray<M>,
  name: Method | undefined,
) =>
  Effect.suspend(() => {
    const method =
      name === undefined
        ? named.length === 1
          ? named[0]
          : undefined
        : named.find((candidate) => candidate.name === name);
    if (method !== undefined) {
      return Effect.succeed(method);
    }
    return Effect.fail(
      new SignInMethodError({
        message:
          named.length === 0
            ? `${id} has nothing to sign in to`
            : `${id}: add ${named.map((candidate) => `--method ${candidate.name}`).join(" or ")}`,
      }),
    );
  });

/**
 * Names an Agent with the Providers, Model and shared services it runs with. Every requirement
 * must close here: the Agent's program may need only the provided services, its `Turn` and Turn
 * `Scope`, and (with a non-empty Provider tuple) the selected Model; the Extensions' setups,
 * policies and Commands may need only the provided services and the Model; Providers and the text
 * mapping may need only the provided services. The result keeps the fields as given and adds the
 * resolved `text` mapping, an `acquire` that needs nothing but its owning Scope, and the Providers'
 * `credentials`, `signIn` and `signOut`. Nothing is acquired, provisioned or authenticated here.
 * Throws on duplicate
 * Provider ids.
 */
export const make = <
  Ag extends Agent.Any & Agent.Variance<never, never, SuppliedConfig<Keys, Provide, Providers>>,
  Keys extends keyof ConfigurationOptions<never, readonly [], never>,
  const Providers extends ReadonlyArray<
    Provider.Provider<string, ReadonlyArray<string>, unknown, Supplied<Keys, Provide>>
  > = readonly [],
  // The constraint, not `never`: a default is what a Layer built in the list is first typed
  // against, and a narrower one would type it instead of its own arguments.
  const Provide extends Provided = Provided,
>(
  options: ConfigurationOptions<Ag, Providers, Provide> & {
    // Written, `provide` holds a Layer or a list, never `undefined`: whether it was written is
    // what decides it provides anything.
    readonly [Key in Keys]-?: Key extends "provide" ? NonNullable<unknown> : unknown;
  },
): Configuration<Ag, Providers, Provide> => {
  // Each field read once, inherited ones included, so the checks, the result and acquisition all
  // see the same values.
  const { agent, provide, providers, model } = options;
  const fields = {
    agent,
    ...(provide === undefined ? undefined : { provide }),
    ...(providers === undefined ? undefined : { providers }),
    ...(model === undefined ? undefined : { model }),
  };
  const declared: ReadonlyArray<Providers[number]> = providers ?? [];
  const ids = new Set<string>();
  const methods = new Map<string, ReadonlyArray<SignInMethod>>();
  for (const provider of declared) {
    if (ids.has(provider.id)) {
      throw new TypeError(`Duplicate Provider id "${provider.id}"`);
    }
    ids.add(provider.id);
    methods.set(provider.id, provider.methods);
  }
  // SAFETY: the one erasure point. This signature is what proves the Agent's requirements are
  // covered: the program's are the provided services, Turn, Scope and (only with a non-empty
  // Provider tuple) the Model services `acquire` provides; the Extensions' are the provided
  // services and the Model; Provider and text requirements are the provided services; what is
  // provided needs nothing. `acquire` runs on the erased types. Two steps, because a specific Agent
  // is not an `AnyOptions`: its policy accepts only its own Tools' names, which `acquire` honours.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- the erasure from the checked Configuration to the types `acquire` runs on
  const erased = fields as unknown as ErasedOptions;
  const mapping = erased.agent.text ?? identityText;
  // The mapping is Agent code, so a Host running it with the shared services never hands it the
  // Configuration's conversations.
  const text = {
    // Suspended, so the mask also covers what a callback does before it returns its Effect.
    parse: (value: string) =>
      Effect.suspend(() => mapping.parse(value)).pipe(
        Effect.provideService(Transcripts, undefined),
      ),
    render: (result: Agent.Result<Ag>) =>
      Effect.suspend(() => mapping.render(result)).pipe(
        Effect.provideService(Transcripts, undefined),
      ),
  };
  return {
    ...fields,
    // SAFETY: the Agent's own mapping, or without one the identity (its program accepts any string
    // and returns a string, as `Agent.make` requires, and its renderer's error is
    // `TextMappingError`), each callback run unchanged apart from a withheld reference.
    text: text as Agent.Text<Ag>,
    // SAFETY: `acquire` runs the same Configuration, so its values have exactly these types.
    acquire: (selection = {}) =>
      acquire(erased, selection) as ReturnType<Configuration<Ag, Providers, Provide>["acquire"]>,
    credentials: Effect.scoped(
      Effect.flatMap(Layer.build(providedLayer(erased.provide)), (services) =>
        Effect.forEach(declared, ({ id, credential, methods }) =>
          Effect.map(Effect.provideContext(credential, services), (status) => ({
            id,
            ...status,
            methods: methods.map(({ name }) => name),
          })),
        ),
      ),
    ).pipe(Effect.orDie),
    signIn: (id, method) =>
      Effect.flatMap(signingIn(id, methods.get(id) ?? [], method), ({ signIn }) => signIn),
    // Only the methods that keep their own credential sign out.
    signOut: (id, method) =>
      Effect.flatMap(
        signingIn(
          id,
          (methods.get(id) ?? []).flatMap(({ name, signOut }) =>
            signOut === undefined ? [] : [{ name, signOut }],
          ),
          method,
        ),
        ({ signOut }) => signOut,
      ),
  };
};
