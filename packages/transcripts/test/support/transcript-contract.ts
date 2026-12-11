import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Prompt, ResponseIdTracker } from "effect/ai";
import { Turn } from "@mitome/core";
import type { TranscriptId } from "@mitome/core";
import { Session } from "@mitome/core/kernel";

/** A Turn that stages one user Message, needing no Model. */
const user = (text: string) =>
  Effect.flatMap(Turn, (turn) =>
    turn.stage(Prompt.userMessage({ content: [Prompt.textPart({ text })] })),
  );

const texts = (messages: ReadonlyArray<Prompt.Message>) =>
  messages.map((message) =>
    message.role === "user" && message.content[0]?.type === "text" ? message.content[0].text : "",
  );

/**
 * What a Session keeps on any storage, the same as on its own memory: Entries committed under the
 * position, a move and the Branch it starts, and the history, position and tree read back. Where
 * `reopen` reads a conversation again from where it is kept, a second Session opens it where the
 * first left it, and a writer whose view is stale is refused with `conflict` and fenced.
 */
export const transcriptContract = <E>(
  name: string,
  storage: {
    /** The storage `Session.make` is given for a new conversation. */
    readonly fresh: Effect.Effect<Session.Transcript | undefined, E>;
    /** The conversation `id` names, read again from where it is kept. */
    readonly reopen?: (id: TranscriptId) => Effect.Effect<Session.Transcript, E>;
  },
) =>
  describe(`a Session on ${name}`, () => {
    it.live("commits Entries under the position, moves it and branches from there", () =>
      Effect.gen(function* () {
        const session = yield* Session.make({ transcript: yield* storage.fresh });
        yield* session.run(user("one"));
        const one = yield* session.position;
        yield* session.run(user("two"));
        const two = yield* session.position;
        expect(texts(yield* session.history)).toEqual(["one", "two"]);

        yield* session.moveTo(one);
        expect(texts(yield* session.history)).toEqual(["one"]);
        expect(yield* session.position).toBe(one);
        yield* session.run(user("other"));
        const other = yield* session.position;
        expect(texts(yield* session.history)).toEqual(["one", "other"]);
        expect(yield* session.tree).toEqual([
          { id: one, parent: undefined },
          { id: two, parent: one },
          { id: other, parent: one },
        ]);

        yield* session.moveTo(undefined);
        expect(yield* session.history).toEqual([]);
        expect(yield* session.position).toBeUndefined();
        yield* session.run(user("fresh"));
        expect(texts(yield* session.history)).toEqual(["fresh"]);
        expect((yield* session.tree).filter((entry) => entry.parent === undefined)).toHaveLength(2);
      }),
    );

    // Effect's ResponseIdTracker stands for a Provider that continues its last response.
    it.live(
      "after a move, hands back a Branch a Provider does not continue from the one left",
      () =>
        Effect.gen(function* () {
          const session = yield* Session.make({ transcript: yield* storage.fresh });
          // @effect-diagnostics-next-line unstableApiUsage:off
          const tracker = yield* ResponseIdTracker.make;
          const done = Prompt.assistantMessage({ content: [Prompt.textPart({ text: "done" })] });
          yield* session.run(
            Effect.andThen(
              user("one"),
              Effect.flatMap(Turn, (turn) => turn.stage(done)),
            ),
          );
          const one = yield* session.position;
          yield* session.run(user("two"));
          tracker.markParts(yield* session.history, "resp-two");

          yield* session.moveTo(one);
          const three = Prompt.userMessage({ content: [Prompt.textPart({ text: "three" })] });
          const prepared = tracker.prepareUnsafe(
            Prompt.fromMessages([...(yield* session.history), three]),
          );
          expect(Option.getOrUndefined(prepared)?.previousResponseId).not.toBe("resp-two");
        }),
    );

    const { reopen } = storage;
    if (reopen === undefined) {
      return;
    }

    it.live("opens it again at the Branch, position and tree a Session left", () =>
      Effect.gen(function* () {
        const transcript = yield* storage.fresh;
        const first = yield* Session.make({ transcript });
        yield* first.run(user("one"));
        const one = yield* first.position;
        yield* first.run(user("two"));
        yield* first.moveTo(one);
        yield* first.run(user("other"));

        const reopened = yield* Session.make({ transcript: yield* reopen(first.transcript) });
        expect(reopened.transcript).toBe(first.transcript);
        expect(texts(yield* reopened.history)).toEqual(["one", "other"]);
        expect(yield* reopened.position).toBe(yield* first.position);
        expect(yield* reopened.tree).toEqual(yield* first.tree);
      }),
    );

    it.live("refuses a stale writer with conflict, storing nothing, and fences it", () =>
      Effect.gen(function* () {
        const first = yield* Session.make({ transcript: yield* storage.fresh });
        yield* first.run(user("one"));
        // Each stale writer is a Session of its own, as a conflict fences the Session that met it.
        const staleMover = yield* Session.make({ transcript: yield* reopen(first.transcript) });
        const second = yield* Session.make({ transcript: yield* reopen(first.transcript) });
        yield* second.run(user("two"));

        expect(yield* Effect.flip(first.run(user("stale")))).toMatchObject({
          outcome: "conflict",
        });
        expect((yield* first.turns)[1]).toMatchObject({ phase: "uncertain", entries: [] });
        expect(yield* Effect.flip(first.run(user("again")))).toMatchObject({
          _tag: "SessionFencedError",
        });
        expect(yield* Effect.flip(staleMover.moveTo(undefined))).toMatchObject({
          outcome: "conflict",
        });
        const reopened = yield* Session.make({ transcript: yield* reopen(first.transcript) });
        expect(texts(yield* reopened.history)).toEqual(["one", "two"]);
        expect(yield* reopened.tree).toHaveLength(2);
      }),
    );
  });
