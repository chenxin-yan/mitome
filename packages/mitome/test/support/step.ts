import { expect } from "@effect/vitest";
import { Effect, Layer, Stream } from "effect";
import { LanguageModel, Prompt } from "effect/ai";
import type { AiError, Response } from "effect/ai";
import { Turn } from "../../src/index.js";

/** Stages one user Message in the current Turn. */
export const user = (value: string) =>
  Effect.gen(function* () {
    const turn = yield* Turn;
    yield* turn.stage(Prompt.userMessage({ content: [Prompt.textPart({ text: value })] }));
  });

/** One scripted generation: encoded response parts, or a native failure. */
export type Script = Array<
  ReadonlyArray<Response.PartEncoded> | Effect.Effect<never, AiError.AiError>
>;

export const call = (id: string, name: string, key = id): Response.ToolCallPartEncoded => ({
  type: "tool-call",
  id,
  name,
  params: { key },
});

export const text = (value: string): Response.TextPartEncoded => ({ type: "text", text: value });

export const finish = (reason: Response.FinishReason): Response.FinishPartEncoded => ({
  type: "finish",
  reason,
  usage: { inputTokens: {}, outputTokens: {} },
});

export const remoteCall = (id: string, name: string): Response.ToolCallPartEncoded => ({
  type: "tool-call",
  id,
  name,
  params: { key: id },
  providerExecuted: true,
});

export const remoteResult = (id: string, name: string): Response.ToolResultPartEncoded => ({
  type: "tool-result",
  id,
  name,
  result: "remote",
  isFailure: false,
  providerExecuted: true,
});

/** A scripted native `LanguageModel.make` Model; each generation logs `generate:<prompt length>`. */
export const scriptedModel = (script: Script, log: Array<string>) =>
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) =>
        Effect.gen(function* () {
          log.push(`generate:${options.prompt.content.length}`);
          const next = script.shift();
          if (next === undefined) {
            return yield* Effect.die(new Error("script exhausted"));
          }
          if (Effect.isEffect(next)) {
            return yield* next;
          }
          return [...next];
        }),
      streamText: () => Stream.die(new Error("not streamed")),
    }),
  );

/** A constructor's refusal: a message that starts with what is refused and names the field. */
export const refusal = (prefix: string, field: string) =>
  new RegExp(`^${prefix}: [^]*\\b${field}\\b`);

/** Expects `make` to throw a `TypeError` that starts with `prefix` and names `field`. */
export const refuses = (make: () => void, prefix: string, field: string) => {
  expect(make).toThrow(TypeError);
  expect(make).toThrow(refusal(prefix, field));
};
