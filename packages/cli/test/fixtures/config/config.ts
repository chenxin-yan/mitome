// An offline Configuration for the CLI tests: a scripted Model, no network or credentials.
// Set MITOME_FIXTURE_LOG to record what was acquired, provisioned, run and cleaned up, and
// MITOME_FIXTURE_HOLD_RELEASE to make releasing the layer never finish.
import { Effect, Layer, Stream } from "effect";
import { AiError, LanguageModel } from "effect/ai";
import { Mitome, Provider } from "@mitome/core";
import { record } from "../record.ts";
import { stubCredential, stubSignIn } from "../sign-in.ts";
import { agent, Greeting } from "./agent.ts";

/**
 * Echoes the last user text, prefixed with the provisioned Model id; `charge` first asks for one
 * Tool Call, and the next request's Tool result is recorded as `request:<result>`;
 * `unauthenticated` fails as a Model whose credential is rejected.
 */
export const echoModel = (modelId: string) =>
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) => {
        const user = options.prompt.content.findLast((message) => message.role === "user");
        const said = user?.content.map((part) => (part.type === "text" ? part.text : "")) ?? [];
        if (said.join("") === "unauthenticated") {
          return Effect.fail(
            AiError.make({
              module: "Fixture",
              method: "generateText",
              reason: new AiError.AuthenticationError({ kind: "InvalidKey" }),
            }),
          );
        }
        return Effect.sync(() => {
          const last = options.prompt.content.at(-1);
          if (said.join("") === "charge" && last?.role === "user") {
            return [
              { type: "tool-call", id: "call-1", name: "charge", params: { cents: "250" } },
              {
                type: "finish",
                reason: "tool-calls",
                usage: { inputTokens: {}, outputTokens: {} },
              },
            ];
          }
          let reply = said.join("");
          if (last?.role === "tool") {
            const part = last.content.find((part) => part.type === "tool-result");
            record(`request:${JSON.stringify(part?.result)}`);
            reply = part?.isFailure === true ? "not charged" : "charged";
          }
          return [
            { type: "text", text: `${modelId}: ${reply}` },
            { type: "finish", reason: "stop", usage: { inputTokens: {}, outputTokens: {} } },
          ];
        });
      },
      streamText: () => Stream.die(new Error("not streamed")),
    }),
  );

export const scripted = Provider.make("scripted", {
  modelIds: ["echo"],
  credential: Effect.sync(() =>
    process.env.FIXTURE_API_KEY
      ? { ready: true, method: "apiKey", source: "FIXTURE_API_KEY (environment)" }
      : { ready: false },
  ),
  provision: (modelId) => {
    if (modelId === "defect") {
      throw new ReferenceError("fixture provisioning defect");
    }
    return Layer.unwrap(
      Effect.gen(function* () {
        record(`provision:${modelId}`);
        yield* Effect.addFinalizer(() => Effect.sync(() => record(`release-model:${modelId}`)));
        return echoModel(modelId);
      }),
    );
  },
  models: { echo: { contextWindow: 8192 } },
});

const stub = Provider.make("stub", {
  modelIds: [],
  credential: stubCredential,
  provision: () => echoModel("stub"),
  methods: [stubSignIn],
});

const layer = Layer.effect(
  Greeting,
  Effect.acquireRelease(
    Effect.sync(() => (record("infra:acquire"), { prefix: "> " })),
    () =>
      process.env.MITOME_FIXTURE_HOLD_RELEASE === undefined
        ? Effect.sync(() => record("infra:release"))
        : Effect.never,
  ),
);

export const config = Mitome.make({
  agent,
  provide: layer,
  providers: [scripted, stub],
  model: "scripted/echo",
});
