import { inspect } from "node:util";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Context, Effect, Exit, Layer, Stream } from "effect";
import { LanguageModel } from "effect/ai";
import { Provider } from "../src/index.js";
import { parseQualifiedModelId } from "../src/session/internal.js";
import { testLanguageModel } from "./support/provider.js";

const stubLayer = Layer.succeed(
  LanguageModel.LanguageModel,
  testLanguageModel(() => Stream.empty),
);

describe("Provider.make", () => {
  it("rejects Provider ids that cannot form a Qualified Model id", () => {
    const invalidIds: ReadonlyArray<string> = ["", "invalid/id"];
    for (const id of invalidIds) {
      expect(() => Provider.make(id, { modelIds: [], provision: () => stubLayer })).toThrowError(
        "Provider id must be non-empty and contain no '/'",
      );
    }
  });

  it.effect("takes its credential and Model metadata as optional fields", () =>
    Effect.gen(function* () {
      const bare = Provider.make("bare", { modelIds: [], provision: () => stubLayer });
      expect(yield* bare.credential).toEqual({ ready: true });
      expect(bare.models).toEqual({});
      expect(bare.methods).toEqual([]);
      const keyed = Provider.make("keyed", {
        modelIds: [],
        credential: Effect.succeed({ ready: false }),
        provision: () => stubLayer,
      });
      expect(yield* keyed.credential).toEqual({ ready: false });
    }),
  );

  it.effect("carries the methods to sign in by it is given", () =>
    Effect.gen(function* () {
      const events: Array<string> = [];
      const provider = Provider.make("signing", {
        modelIds: [],
        provision: () => stubLayer,
        methods: [
          {
            name: "apiKey",
            label: "API key",
            signIn: Effect.sync(() => void events.push("in")),
            signOut: Effect.sync(() => void events.push("out")),
          },
          { name: "device", label: "Device code", signIn: Effect.void },
        ],
      });
      expect(provider.methods.map(({ name, label }) => [name, label])).toEqual([
        ["apiKey", "API key"],
        ["device", "Device code"],
      ]);
      yield* provider.methods[0]!.signOut!;
      expect(events).toEqual(["out"]);
      // Another method signs out of what it got.
      expect(provider.methods[1]).not.toHaveProperty("signOut");
    }),
  );

  it("exposes only its id and Model catalog hints", () => {
    const provider = Provider.make("example", {
      modelIds: ["known"] as const,
      provision: () => stubLayer,
      models: { known: { contextWindow: 128_000 } },
    });

    expect(Object.keys(provider)).toEqual(["id", "modelIds", "models", "credential", "methods"]);
  });

  it.effect("works as a spread copy, as its type says", () =>
    Effect.gen(function* () {
      const provider = Provider.make("example", {
        modelIds: ["known"] as const,
        provision: () => stubLayer,
      });
      const copy = { ...provider };
      expect((yield* copy.credential).ready).toBe(true);
      const built = yield* Effect.exit(Effect.scoped(Layer.build(Provider.model(copy, "known"))));
      expect(Exit.isSuccess(built)).toBe(true);
    }),
  );

  it.effect("shows nothing its credential or methods captured when serialised or inspected", () =>
    Effect.gen(function* () {
      const key = "synthetic-sentinel-key";
      const captured = Effect.map(Effect.succeed(key), (value) => value.length);
      const provider = Provider.make("keyed", {
        modelIds: [],
        provision: () => stubLayer,
        credential: Effect.map(captured, (length) => ({ ready: length > 0 })),
        methods: [
          {
            name: "apiKey",
            label: "API key",
            signIn: Effect.asVoid(captured),
            signOut: Effect.asVoid(captured),
          },
        ],
      });
      for (const shown of [provider, { ...provider }]) {
        expect(JSON.stringify(shown)).not.toContain(key);
        expect(inspect(shown, { depth: Infinity })).not.toContain(key);
      }
      expect(yield* { ...provider }.credential).toEqual({ ready: true });
      yield* provider.methods[0]!.signOut!;
    }),
  );

  it("refuses a context window that is not finite", () => {
    const withWindow = (contextWindow: number) =>
      Provider.make("example", {
        modelIds: ["known"] as const,
        provision: () => stubLayer,
        models: { known: { contextWindow } },
      });

    expect(() => withWindow(Infinity)).toThrow(
      "Provider models must give each Model id a finite contextWindow",
    );
    expect(() => withWindow(Number.NaN)).toThrow(TypeError);
    expect(withWindow(128_000).models).toEqual({
      known: { contextWindow: 128_000 },
    });
  });

  it("keeps a serviceful Provider's requirement once its type is erased", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        class Upstream extends Context.Service<Upstream, { readonly url: string }>()(
          "test/Upstream",
        ) {}
        // Provisioning actually needs Upstream, so it is not a closed Provider.
        const serviceful = Provider.make("serviceful", {
          modelIds: [] as const,
          provision: () =>
            Layer.effect(
              LanguageModel.LanguageModel,
              Effect.andThen(Upstream, Effect.succeed(testLanguageModel(() => Stream.empty))),
            ),
        });
        const loaded: Provider.AnyProvider = serviceful;
        // Catalog data work for the erased Provider.
        expect(loaded.id).toBe("serviceful");
        // Running it needs the service it declared: its type keeps an unknown requirement, and
        // supplying the service is what makes it run.
        const built = yield* Effect.exit(
          Effect.scoped(Layer.build(Provider.model(serviceful, "m"))).pipe(
            Effect.provideService(Upstream, { url: "http://upstream" }),
          ),
        );
        expect(Exit.isSuccess(built)).toBe(true);
        // A counterexample outside the type system: without the service it defects.
        const unprovided: Effect.Effect<unknown, unknown, never> = Effect.scoped(
          // SAFETY: deliberate counterexample erasing the requirement to show what it guards.
          Layer.build(Provider.model(loaded, "m")) as Effect.Effect<unknown, unknown, never>,
        );
        const missing = yield* Effect.exit(unprovided);
        expect(Exit.isFailure(missing) && Cause.hasDies(missing.cause)).toBe(true);
      }),
    ));

  // Selection and metadata assertions kept from the deleted legacy Model resolver, at the surviving
  // Provider boundaries.
  it("splits Qualified Model ids at the first slash and rejects malformed ones", () => {
    expect(parseQualifiedModelId("test/known")).toEqual({ providerId: "test", modelId: "known" });
    expect(parseQualifiedModelId("test/org/nested")).toEqual({
      providerId: "test",
      modelId: "org/nested",
    });
    for (const malformed of ["malformed", "/model", "test/"]) {
      expect(parseQualifiedModelId(malformed)).toBeUndefined();
    }
  });

  it("keeps Provider-declared context windows, with none guessed for unknown ids", () => {
    const provider = Provider.make("test", {
      modelIds: ["known"] as const,
      provision: () => stubLayer,
      models: { known: { contextWindow: 128_000 }, "org/nested": { contextWindow: 32_000 } },
    });
    const { models } = provider;
    expect(models["known"]?.contextWindow).toBe(128_000);
    expect(models["org/nested"]?.contextWindow).toBe(32_000);
    expect(models["unknown"]).toBeUndefined();
  });

  it("keeps a provisioning failure and defect native when its binding is built", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        class ProvisionFailed extends Error {}
        const failure = new ProvisionFailed("provision failed");
        const failing = Provider.make("failing", {
          modelIds: [] as const,
          provision: () => Layer.effect(LanguageModel.LanguageModel, Effect.fail(failure)),
        });
        const failed = yield* Effect.exit(Effect.scoped(Layer.build(Provider.model(failing, "m"))));
        expect(Exit.isFailure(failed) && Cause.squash(failed.cause)).toBe(failure);
        const throwing = Provider.make("throwing", {
          modelIds: [] as const,
          provision: () => {
            throw failure;
          },
        });
        const thrown = yield* Effect.exit(
          Effect.scoped(Layer.build(Provider.model(throwing, "m"))),
        );
        expect(Exit.isFailure(thrown) && Cause.hasDies(thrown.cause)).toBe(true);
      }),
    ));
});
