import { describe, expect, it } from "@effect/vitest";
import { Effect, Predicate, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { localTools, Session, step } from "../../src/kernel.js";
import { call, scriptedModel } from "../support/step.js";
import { recordingTranscript } from "../support/transcript.js";

// A Step's local Tool results, as the program reads them from the Step it ran.

describe("Step Tool results", () => {
  it.effect("returns the native result while a Transcript stores only encoded data", () =>
    Effect.gen(function* () {
      class Native {
        readonly marker = "owner-only-marker";
        constructor(readonly value: string) {}
      }
      const Owned = Tool.make("owned", {
        parameters: Schema.Struct({ key: Schema.String }),
        success: Schema.Struct({ value: Schema.String }),
      });
      const OwnedKit = Toolkit.make(Owned);
      const native = new Native("encoded");
      let saved = "";
      const owned = yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* Session.make({
            transcript: recordingTranscript((entry) =>
              Effect.sync(() => void (saved = JSON.stringify(entry.messages))),
            ).transcript,
          });
          const tools = yield* localTools(OwnedKit, { owned: () => Effect.succeed(native) });
          const result = yield* session.run(
            step({ tools }).pipe(Effect.provide(scriptedModel([[call("a", "owned")]], []))),
          );
          return Predicate.isTagged(result, "Complete") ? result.results : [];
        }),
      );
      expect(owned[0]?.result).toBe(native);
      expect(saved).toContain("encoded");
      expect(saved).not.toContain("owner-only-marker");
    }),
  );
});
