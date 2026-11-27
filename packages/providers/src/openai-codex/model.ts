import { Effect, Layer, Option, Predicate, Stream } from "effect";
import { Turn } from "@mitome/core";
import type { TranscriptId } from "@mitome/core";
import type { AbsolutePath } from "@mitome/core/internal";
import type { AiError, Response } from "effect/ai";
import { LanguageModel } from "effect/ai";
import { FetchHttpClient, HttpClient } from "effect/http";
import { oauth } from "./constants.js";
import { CredentialStore, fsCredentialStoreLayer } from "./credential-store.js";
import { credentialError } from "./request.js";
import { rejectingModelRedirects } from "../shared/model-http-client.js";
import { platformLayer } from "../shared/platform.js";
import { streamText } from "./transport.js";
import type { CodexOptions } from "./types.js";

/**
 * Folds the complete Codex stream into non-streaming response parts, keeping reasoning, Tool
 * Calls, metadata and the finish part (with an explicit incomplete reason) rather than only text.
 */
const completeParts = (
  parts: Iterable<Response.StreamPartEncoded>,
): Array<Response.PartEncoded> => {
  const output: Array<Response.PartEncoded> = [];
  const texts = new Map<string, string>();
  const reasoning = new Map<string, string>();
  for (const part of parts) {
    switch (part.type) {
      case "text-start":
        texts.set(part.id, "");
        break;
      case "text-delta":
        texts.set(part.id, (texts.get(part.id) ?? "") + part.delta);
        break;
      case "text-end": {
        // Native keeps a refusal explanation in the text's `metadata.openai.refusal`.
        const text = texts.get(part.id) ?? "";
        const openai = part.metadata?.openai;
        output.push(
          Predicate.isNullish(openai)
            ? { type: "text", text }
            : { type: "text", text, metadata: { openai } },
        );
        texts.delete(part.id);
        break;
      }
      case "reasoning-start":
        reasoning.set(part.id, "");
        break;
      case "reasoning-delta":
        reasoning.set(part.id, (reasoning.get(part.id) ?? "") + part.delta);
        break;
      case "reasoning-end":
        output.push({
          type: "reasoning",
          text: reasoning.get(part.id) ?? "",
          metadata: part.metadata,
        });
        reasoning.delete(part.id);
        break;
      case "tool-params-start":
      case "tool-params-delta":
      case "tool-params-end":
        // The complete Tool Call part follows its parameter deltas.
        break;
      case "error":
        // Codex fails the stream on errors rather than emitting error parts.
        break;
      case "tool-call":
      case "tool-result":
      case "tool-approval-request":
      case "file":
      case "source":
      case "response-metadata":
      case "finish":
        output.push(part);
        break;
    }
  }
  // Text whose item never closed before the terminal event is still part of the response.
  for (const text of texts.values()) {
    output.push({ type: "text", text });
  }
  return output;
};

/**
 * Derives the session id Codex keys its cache by from the conversation's Transcript id, so every
 * process and every built Model of one conversation sends the same id, and never the Transcript
 * id itself, which may be any string.
 */
const deriveSessionId = (transcript: TranscriptId) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(`mitome:codex:session:${transcript}`)),
  ).pipe(
    Effect.map((digest) => {
      // Version 4 UUID shape: the shape of the random id the backend is known to accept.
      const view = new DataView(digest);
      view.setUint8(6, (view.getUint8(6) & 0x0f) | 0x40);
      view.setUint8(8, (view.getUint8(8) & 0x3f) | 0x80);
      const hex = Array.from(new Uint8Array(digest, 0, 16), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }),
  );

/** Builds the Codex LanguageModel Layer for one Provider-native Model id, signed in from `file`. */
export const codexLayer = (model: string, file: AbsolutePath, options: CodexOptions) => {
  const baseUrl = (options.baseUrl ?? "https://chatgpt.com/backend-api").replace(/\/+$/, "");
  const tokenUrl = options.tokenUrl ?? oauth.tokenUrl;
  return Layer.effect(
    LanguageModel.LanguageModel,
    Effect.gen(function* () {
      // Outside a Session there is no conversation to keep, so the built Model keeps one id.
      const randomSessionId = crypto.randomUUID();
      // Model requests only: the credential store keeps the plain client for token refreshes.
      const httpClient = yield* Effect.flatMap(HttpClient.HttpClient, rejectingModelRedirects);
      const credentialStore = yield* CredentialStore;
      const requestStream = (
        providerOptions: LanguageModel.ProviderOptions,
      ): Stream.Stream<Response.StreamPartEncoded, AiError.AiError> =>
        Stream.unwrap(
          Effect.serviceOption(Turn).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.succeed(randomSessionId),
                onSome: (turn) => deriveSessionId(turn.session.transcript),
              }),
            ),
            Effect.map((sessionId) => streamText(model, baseUrl, sessionId, providerOptions)),
          ),
        ).pipe(
          Stream.provideService(HttpClient.HttpClient, httpClient),
          Stream.provideService(CredentialStore, credentialStore),
        );
      yield* credentialStore.loadCredential.pipe(Effect.mapError(credentialError));
      return yield* LanguageModel.make({
        streamText: requestStream,
        generateText: (providerOptions) =>
          Stream.runCollect(requestStream(providerOptions)).pipe(Effect.map(completeParts)),
      });
    }),
  ).pipe(
    Layer.provide(fsCredentialStoreLayer(file, tokenUrl).pipe(Layer.provide(platformLayer))),
    Layer.provideMerge(FetchHttpClient.layer),
  );
};
