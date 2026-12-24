import { types } from "node:util";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Predicate, Schema, SchemaGetter } from "effect";
import type { LanguageModel, Response } from "effect/ai";
import { Prompt, Tool, Toolkit } from "effect/ai";
import { Approver, MessageJson, Turn } from "../../src/index.js";
import { localTools, Session, step } from "../../src/kernel.js";
import { call, scriptedModel } from "../support/step.js";
import { recordingTranscript } from "../support/transcript.js";

// The conversation holds plain data, never live objects: a Tool's schema turns a live value into
// data, the kernel checks what reaches the conversation at the door, and a store picks its format.

const encodeMessage = Schema.encodeEffect(Prompt.Message);
const decodeMessage = Schema.decodeUnknownEffect(Prompt.Message);
const decodeJson = Schema.decodeUnknownSync(Schema.Json);

/** What any store reads back: the encoded form, through a format, decoded again. */
const readBack = (message: Prompt.Message) =>
  Effect.flatMap(encodeMessage(message), (encoded) =>
    // oxlint-disable-next-line unicorn/prefer-structured-clone -- the round trip through JSON is the store's format
    decodeMessage(JSON.parse(JSON.stringify(encoded))),
  );

/** The codec's own refusal of `message`, so tests check the kernel carries it, not Effect's wording. */
const refusal = (message: Prompt.Message) =>
  Effect.flip(Schema.encodeEffect(MessageJson)(message)).pipe(Effect.map((error) => error.message));

const paramsMessage = <A>(params: A) =>
  Prompt.assistantMessage({
    content: [Prompt.toolCallPart({ id: "c1", name: "loose", params, providerExecuted: false })],
  });

const resultMessage = <A>(value: A) =>
  Prompt.toolMessage({
    content: [
      Prompt.toolResultPart({
        id: "call",
        name: "tool",
        isFailure: false,
        providerExecuted: false,
        result: value,
      }),
    ],
  });

/** A record that comes back to itself. */
interface Loop {
  readonly name: string;
  self?: Loop;
}

/** Values that are not JSON, with what they are. */
const liveValues = () => {
  const cycle: Loop = { name: "loop" };
  cycle.self = cycle;
  return [
    ["a Date", { when: new Date(0) }],
    ["NaN", { reading: Number.NaN }],
    ["Infinity", { reading: Number.POSITIVE_INFINITY }],
    ["a Set", { values: new Set(["one"]) }],
    ["a Map", { values: new Map([["one", 1]]) }],
    ["a Point", { at: new (class Point {})() }],
    ["a bigint", { count: 1n }],
    ["a cycle", cycle],
    ["a function", { toJSON: () => "x" }],
    ["a field of undefined", { kept: 1, gone: undefined }],
  ] as const;
};

/** JSON a getter and a Proxy hand out when read. */
const readOnRequest = () => ({
  getter: {
    get reading() {
      return 1;
    },
  },
  proxied: new Proxy({ kept: ["x"] }, {}),
});

/** A leaf under more levels of records than the stack has frames. */
type Nested<Leaf> = Leaf | { readonly deeper: Nested<Leaf> };
const deeplyNested = <Leaf>(leaf: Leaf) => {
  let nested: Nested<Leaf> = leaf;
  for (let level = 0; level < 100_000; level += 1) {
    nested = { deeper: nested };
  }
  return nested;
};

/** The record under `deeper` levels of `nested`, or `undefined` where it ends sooner. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- walks a value a handler received, whatever its schema decoded
const levelOf = (nested: unknown, deeper: number) => {
  let level = nested;
  for (let index = 0; index < deeper; index += 1) {
    level = Predicate.hasProperty(level, "deeper") ? level.deeper : undefined;
  }
  return level;
};

describe("MessageJson", () => {
  const encode = Schema.encodeEffect(MessageJson);
  const decode = Schema.decodeEffect(MessageJson);

  it.effect("refuses a Message that is not plain data and reads plain data back", () =>
    Effect.gen(function* () {
      const inherited = Object.setPrototypeOf({}, { kept: "x" });
      const holes: Array<number> = [];
      holes[1] = 1;
      for (const value of [
        ...liveValues().map(([, live]) => live),
        undefined,
        inherited,
        holes,
        [undefined],
      ]) {
        expect(Exit.isFailure(yield* Effect.exit(encode(resultMessage(value))))).toBe(true);
      }
      const shared = { kept: "x" };
      for (const value of [
        null,
        true,
        0,
        "",
        [1, "two", [null]],
        { a: { b: [shared, shared] }, toJSON: "text" },
        Object.assign(Object.create(null), { bare: 1 }),
      ]) {
        const message = resultMessage(value);
        expect(yield* decode(yield* encode(message))).toEqual(message);
      }
    }),
  );
});

describe("a staged Message", () => {
  it.effect(
    "holding a value that is not JSON is refused with a Transcript and without, naming where",
    () =>
      Effect.gen(function* () {
        for (const [found, value] of liveValues()) {
          for (const stored of [undefined, recordingTranscript()]) {
            const session =
              stored === undefined
                ? yield* Session.make({})
                : yield* Session.make({ transcript: stored.transcript });
            const exit = yield* Effect.exit(
              session.run(
                Effect.gen(function* () {
                  const turn = yield* Turn;
                  yield* turn.stage(resultMessage(value));
                }),
              ),
            );
            expect(Exit.hasDies(exit)).toBe(true);
            const defect = Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "";
            expect(defect).toContain("staged tool Message");
            expect(defect, found).toContain(yield* refusal(resultMessage(value)));
            expect(yield* session.history).toEqual([]);
            expect(stored?.stored.entries.size ?? 0).toBe(0);
          }
        }
      }),
  );

  it.effect("holding JSON behind a getter or a Proxy is kept as a plain copy", () =>
    Effect.gen(function* () {
      const original = readOnRequest();
      const session = yield* Session.make({});
      yield* session.run(
        Effect.gen(function* () {
          const turn = yield* Turn;
          yield* turn.stage(resultMessage(original));
        }),
      );
      // Later changes to what was staged reach nothing kept.
      original.proxied.kept.push("later");
      const [kept] = yield* session.history;
      const part = kept?.role === "tool" ? kept.content[0] : undefined;
      const result = part?.type === "tool-result" ? part.result : undefined;
      expect(result).toEqual({ getter: { reading: 1 }, proxied: { kept: ["x"] } });
      const proxied = Predicate.hasProperty(result, "proxied") ? result.proxied : undefined;
      expect(types.isProxy(proxied)).toBe(false);
      const getter = Predicate.hasProperty(result, "getter") ? result.getter : undefined;
      expect(Object.getOwnPropertyDescriptor(getter, "reading")).toMatchObject({ value: 1 });
    }),
  );

  it.effect("holding JSON nested deeper than the stack is kept", () =>
    Effect.gen(function* () {
      const session = yield* Session.make({});
      yield* session.run(
        Effect.gen(function* () {
          const turn = yield* Turn;
          yield* turn.stage(resultMessage(deeplyNested("leaf")));
        }),
      );
      expect(yield* session.history).toHaveLength(1);
    }),
  );

  it.effect(
    "holding a value that is not JSON deeper than the stack is refused, naming its slot",
    () =>
      Effect.gen(function* () {
        const session = yield* Session.make({});
        const exit = yield* Effect.exit(
          session.run(
            Effect.gen(function* () {
              const turn = yield* Turn;
              yield* turn.stage(resultMessage(deeplyNested(new Date(0))));
            }),
          ),
        );
        const defect = Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "";
        expect(defect).toContain("staged tool Message");
        expect(defect).toContain(yield* refusal(resultMessage(deeplyNested(new Date(0)))));
        expect(yield* session.history).toEqual([]);
      }),
  );

  it.effect(
    "holding a value that is not JSON beside a shared subtree is refused, naming its slot",
    () =>
      Effect.gen(function* () {
        // Each level refers to the one below twice: 25 records, but 2^25 paths through them.
        type Shared = string | { readonly left: Shared; readonly right: Shared };
        let node: Shared = "leaf";
        for (let level = 0; level < 25; level += 1) {
          node = { left: node, right: node };
        }
        const session = yield* Session.make({});
        const exit = yield* Effect.exit(
          session.run(
            Effect.gen(function* () {
              const turn = yield* Turn;
              yield* turn.stage(resultMessage({ shared: node, bad: new Date(0) }));
            }),
          ),
        );
        const defect = Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "";
        expect(defect).toContain(yield* refusal(resultMessage({ shared: node, bad: new Date(0) })));
      }),
    1000,
  );

  it.effect("keeps a field named __proto__ as an own field", () =>
    Effect.gen(function* () {
      const labelled: unknown = JSON.parse('{"__proto__":"label","kept":1}');
      const nested: unknown = JSON.parse('{"__proto__":{"inner":1},"kept":1}');
      const session = yield* Session.make({});
      yield* session.run(
        Effect.gen(function* () {
          const turn = yield* Turn;
          yield* turn.stage(resultMessage(labelled), resultMessage(nested));
        }),
      );
      const results = (yield* session.history).map((kept) => {
        const part = kept.role === "tool" ? kept.content[0] : undefined;
        return part?.type === "tool-result" ? part.result : undefined;
      });
      expect(results).toHaveLength(2);
      for (const [result, field] of [
        [results[0], "label"],
        [results[1], { inner: 1 }],
      ] as const) {
        expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
        expect(Object.getOwnPropertyDescriptor(result, "__proto__")?.value).toEqual(field);
        expect(Object.getOwnPropertyDescriptor(result, "kept")?.value).toBe(1);
        expect(Schema.is(Schema.Json)(result)).toBe(true);
      }
    }),
  );

  it.effect("keeps a file part's bytes", () =>
    Effect.gen(function* () {
      for (const data of [new Uint8Array([1, 2, 3]), Buffer.from([1, 2, 3])]) {
        const message = Prompt.userMessage({
          content: [Prompt.filePart({ mediaType: "text/plain", data })],
        });
        const session = yield* Session.make({});
        yield* session.run(
          Effect.gen(function* () {
            const turn = yield* Turn;
            yield* turn.stage(message);
          }),
        );
        expect(yield* session.history).toEqual([yield* readBack(message)]);
      }
    }),
  );

  it.effect("keeps negative zero as zero, which is what a store reads back", () =>
    Effect.gen(function* () {
      const session = yield* Session.make({});
      yield* session.run(
        Effect.gen(function* () {
          const turn = yield* Turn;
          yield* turn.stage(resultMessage({ reading: -0 }));
        }),
      );
      const [kept] = yield* session.history;
      const part = kept?.role === "tool" ? kept.content[0] : undefined;
      const result = part?.type === "tool-result" ? part.result : undefined;
      expect(
        Object.is(Predicate.hasProperty(result, "reading") ? result.reading : undefined, 0),
      ).toBe(true);
    }),
  );
});

describe("a Model response holding a live value", () => {
  const Loose = Tool.make("loose", {
    parameters: Schema.Struct({ value: Schema.Any }),
    success: Schema.String,
  });

  it.effect(
    "fails the Step as malformed, naming the slot, before any policy, Approver or Tool runs",
    () =>
      Effect.gen(function* () {
        for (const [found, value] of liveValues()) {
          const seen: Array<string> = [];
          const program = Effect.gen(function* () {
            const tools = yield* localTools(Toolkit.make(Loose), {
              loose: () => Effect.sync(() => (seen.push("handler"), "ok")),
            });
            return yield* step({
              tools,
              policy: () => Effect.sync(() => (seen.push("policy"), "ask" as const)),
            }).pipe(
              Effect.provideService(Approver, {
                decide: () => Effect.sync(() => (seen.push("approver"), "allow" as const)),
              }),
            );
          });
          const parts: ReadonlyArray<Response.PartEncoded> = [
            { type: "tool-call", id: "c1", name: "loose", params: { value } },
          ];
          const session = yield* Session.make({});
          const exit = yield* Effect.exit(
            session.run(program.pipe(Effect.provide(scriptedModel([parts], [])))),
          );
          const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
          expect(failure).toMatchObject({
            _tag: "StepProtocolError",
            reason: "malformed-response",
          });
          expect(String(failure), found).toContain(yield* refusal(paramsMessage({ value })));
          expect(seen).toEqual([]);
        }
      }),
  );

  it.effect("fails the Step as malformed when the value is deeper than the stack", () =>
    Effect.gen(function* () {
      const program = Effect.gen(function* () {
        const tools = yield* localTools(Toolkit.make(Loose), {
          loose: () => Effect.succeed("ok"),
        });
        return yield* step({ tools });
      });
      const parts: ReadonlyArray<Response.PartEncoded> = [
        { type: "tool-call", id: "c1", name: "loose", params: { value: deeplyNested(1n) } },
      ];
      const session = yield* Session.make({});
      const exit = yield* Effect.exit(
        session.run(program.pipe(Effect.provide(scriptedModel([parts], [])))),
      );
      const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
      expect(failure).toMatchObject({ _tag: "StepProtocolError", reason: "malformed-response" });
      expect(String(failure)).toContain(yield* refusal(paramsMessage({ value: deeplyNested(1n) })));
    }),
  );
});

describe("Tool Call parameters nested deeper than the stack", () => {
  it.effect("are dispatched, and the handler receives them frozen", () =>
    Effect.gen(function* () {
      const Loose = Tool.make("loose", {
        parameters: Schema.Struct({ value: Schema.Any }),
        success: Schema.String,
      });
      const received: Array<Schema.Json> = [];
      const program = Effect.gen(function* () {
        const tools = yield* localTools(Toolkit.make(Loose), {
          loose: ({ value }) => Effect.sync(() => (received.push(decodeJson(value)), "ok")),
        });
        return yield* step({ tools });
      });
      const parts: ReadonlyArray<Response.PartEncoded> = [
        { type: "tool-call", id: "c1", name: "loose", params: { value: deeplyNested("leaf") } },
      ];
      const session = yield* Session.make({});
      yield* session.run(program.pipe(Effect.provide(scriptedModel([parts], []))));
      expect(received).toHaveLength(1);
      expect(Object.isFrozen(received[0])).toBe(true);
      const deepest = levelOf(received[0], 99_999);
      expect(Predicate.hasProperty(deepest, "deeper") && deepest.deeper).toBe("leaf");
      expect(Object.isFrozen(deepest)).toBe(true);
    }),
  );

  it.effect("freezes cross-realm plain objects the same as local ones", () =>
    Effect.gen(function* () {
      const Foreign = Tool.make("foreign", {
        parameters: Schema.Struct({
          value: Schema.Unknown.pipe(
            Schema.decodeTo(Schema.Json, {
              decode: SchemaGetter.transform(() => {
                const foreign: unknown = runInNewContext("({ nested: { ok: true } })");
                return decodeJson(foreign);
              }),
              encode: SchemaGetter.passthrough(),
            }),
          ),
        }),
        success: Schema.String,
      });
      const received: Array<Schema.Json> = [];
      const program = Effect.gen(function* () {
        const tools = yield* localTools(Toolkit.make(Foreign), {
          foreign: ({ value }) => Effect.sync(() => (received.push(value), "ok")),
        });
        return yield* step({ tools });
      });
      const parts: ReadonlyArray<Response.PartEncoded> = [
        { type: "tool-call", id: "c1", name: "foreign", params: { value: null } },
      ];
      const session = yield* Session.make({});
      yield* session.run(program.pipe(Effect.provide(scriptedModel([parts], []))));
      expect(received).toHaveLength(1);
      expect(Object.getPrototypeOf(received[0])).not.toBe(Object.prototype);
      expect(Object.isFrozen(received[0])).toBe(true);
      expect(
        Predicate.hasProperty(received[0], "nested") && Object.isFrozen(received[0].nested),
      ).toBe(true);
    }),
  );
});

describe("Tool Call parameters the Model's owner changes while the Tool runs", () => {
  it.effect("reach the Approver, the handler and the conversation as the same value", () =>
    Effect.gen(function* () {
      const Loose = Tool.make("loose", {
        parameters: Schema.Struct({ value: Schema.Any }),
        success: Schema.String,
      });
      const shown: Array<Schema.Json> = [];
      const received: Array<Schema.Json> = [];
      // The Model's own object, which its owner changes while the Tool runs.
      const retained = { kept: 1 };
      const program = Effect.gen(function* () {
        const tools = yield* localTools(Toolkit.make(Loose), {
          loose: ({ value }) =>
            Effect.sync(() => {
              received.push(decodeJson(value));
              retained.kept = 2;
              return "ok";
            }),
        });
        return yield* step({ tools, policy: () => Effect.succeed("ask" as const) }).pipe(
          Effect.provideService(Approver, {
            decide: ({ params }) => Effect.sync(() => (shown.push(params), "allow" as const)),
          }),
        );
      });
      const parts: ReadonlyArray<Response.PartEncoded> = [
        {
          type: "tool-call",
          id: "c1",
          name: "loose",
          params: { value: retained },
        },
      ];
      const session = yield* Session.make({});
      yield* session.run(program.pipe(Effect.provide(scriptedModel([parts], []))));
      expect(Schema.is(Schema.Json)(shown[0])).toBe(true);
      expect(shown[0]).toEqual({ value: { kept: 1 } });
      expect(Object.keys(Object(received[0]))).toEqual(["kept"]);
      const call = (yield* session.history)[0]?.content[0];
      expect(Predicate.hasProperty(call, "params") ? call.params : undefined).toEqual({
        value: { kept: 1 },
      });
    }),
  );
});

describe("a Tool result", () => {
  const run = <A, E>(
    program: Effect.Effect<A, E, Turn | LanguageModel.LanguageModel>,
    parts: ReadonlyArray<Response.PartEncoded>,
  ) =>
    Effect.gen(function* () {
      const session = yield* Session.make({});
      const exit = yield* Effect.exit(
        session.run(program.pipe(Effect.provide(scriptedModel([parts], [])))),
      );
      return { exit, history: yield* session.history };
    });

  it.effect("whose encoded form is a live object is a defect naming the Tool", () =>
    Effect.gen(function* () {
      // `Schema.Any` encodes nothing, so the live Date would reach the conversation as it is.
      const Loose = Tool.make("clock", {
        parameters: Schema.Struct({ key: Schema.String }),
        success: Schema.Any,
      });
      const program = Effect.gen(function* () {
        const tools = yield* localTools(Toolkit.make(Loose), {
          clock: () => Effect.succeed({ now: new Date(0) }),
        });
        return yield* step({ tools });
      });
      const { exit, history } = yield* run(program, [call("c1", "clock")]);
      expect(Exit.hasDies(exit)).toBe(true);
      const defect = Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "";
      expect(defect).toContain('Tool "clock"');
      expect(defect).toContain(yield* refusal(resultMessage({ now: new Date(0) })));
      expect(history).toEqual([]);
    }),
  );

  it.effect("whose schema encodes a live value keeps the live one for the program", () =>
    Effect.gen(function* () {
      const Clock = Tool.make("clock", {
        parameters: Schema.Struct({ key: Schema.String }),
        success: Schema.Date,
      });
      const when = new Date(0);
      const program = Effect.gen(function* () {
        const tools = yield* localTools(Toolkit.make(Clock), {
          clock: () => Effect.succeed(when),
        });
        return yield* step({ tools });
      });
      const { exit, history } = yield* run(program, [call("c1", "clock")]);
      const result = yield* exit;
      if (!Predicate.isTagged(result, "Complete")) {
        throw new Error("expected a complete Step");
      }
      expect(result.results[0]?.result).toBe(when);
      const tool = history.find((message) => message.role === "tool");
      const part = tool?.role === "tool" ? tool.content[0] : undefined;
      expect(part?.type === "tool-result" && part.result).toBe(when.toISOString());
    }),
  );

  it.effect("is kept as a plain copy, which later reads of the original never reach", () =>
    Effect.gen(function* () {
      const Reading = Tool.make("reading", {
        parameters: Schema.Struct({ key: Schema.String }),
        success: Schema.Any,
      });
      let reads = 0;
      const program = Effect.gen(function* () {
        const tools = yield* localTools(Toolkit.make(Reading), {
          reading: () =>
            Effect.succeed({
              get reading() {
                return (reads += 1);
              },
            }),
        });
        return yield* step({ tools });
      });
      const { exit, history } = yield* run(program, [call("c1", "reading")]);
      expect(Exit.isSuccess(exit)).toBe(true);
      const copied = reads;
      const tool = history.find((message) => message.role === "tool");
      const part = tool?.role === "tool" ? tool.content[0] : undefined;
      const result = part?.type === "tool-result" ? part.result : undefined;
      expect(Object.getOwnPropertyDescriptor(result, "reading")).toMatchObject({ value: copied });
      expect(reads).toBe(copied);
    }),
  );
});
