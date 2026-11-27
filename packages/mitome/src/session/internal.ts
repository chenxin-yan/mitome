import { Schema } from "effect";
import type { Effect, Layer } from "effect";
import type { LanguageModel, Prompt } from "effect/ai";
import type {
  ExecutionLimitError,
  SessionFencedError,
  SessionReleasedError,
  SessionSaveError,
} from "./errors.js";
import type { ExecutionLimits } from "./turn.js";

// The keys under which the kernel keeps its own, typed fields on the values it creates. No entry
// point exports them, so code outside the package cannot name those fields.
export const TurnControlId: unique symbol = Symbol("mitome/TurnControl");
export const SessionOwnedId: unique symbol = Symbol("mitome/SessionOwned");
export const ProviderTypeId: unique symbol = Symbol("mitome/Provider");

/**
 * Controlled-Step access to a Turn, kept on the Turn under `TurnControlId`; not part of what a
 * program is meant to use. Every generation and
 * dispatch first reserves, and `reserve` is a defect once the Turn has ended or its Session is
 * released: a Turn handle that escaped its Turn authorizes nothing.
 */
export interface TurnControl {
  /**
   * Runs one whole controlled Step while holding this Turn's single Step permit, so Steps of the
   * same Turn run one after another in arrival order. Waiting is interruptible and releases
   * nothing it never took. A fenced Session admits no Step.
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
 * Runs work on a fiber its Session's execution Scope owns, as `moveTo` and `tree` do: refused once
 * the Session is released, and interrupted and awaited by its release.
 */
export type SessionOwned = <A, E>(
  effect: Effect.Effect<A, E>,
) => Effect.Effect<A, E | SessionReleasedError>;

/** What `Provider.make` was given that only provisioning reads, kept on the Provider under `ProviderTypeId`. */
export interface ProviderMetadata<E, R> {
  readonly provision: (modelId: string) => Layer.Layer<LanguageModel.LanguageModel, E, R>;
}

/** A Provider id: not empty and without `/`, so that it can open a Qualified Model id. */
export const ProviderIdSchema = Schema.String.check(Schema.isPattern(/^[^/]+$/));

/**
 * Splits a Qualified Model id at its first `/`, leaving later `/` characters in the
 * Provider-native Model id. Returns undefined for anything that cannot select a Model.
 */
export const parseQualifiedModelId = (
  qualifiedModelId: string,
): { readonly providerId: string; readonly modelId: string } | undefined => {
  const separator = qualifiedModelId.indexOf("/");
  if (separator <= 0 || separator === qualifiedModelId.length - 1) {
    return undefined;
  }
  return {
    providerId: qualifiedModelId.slice(0, separator),
    modelId: qualifiedModelId.slice(separator + 1),
  };
};
