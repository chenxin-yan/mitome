import { Context } from "effect";
import type { Effect, Schema } from "effect";
import type { TurnId } from "./turn.js";

/** An answer to one pending Approval; a denial may tell the Model why. */
export type ApprovalDecision = "allow" | "deny" | { readonly deny: string };

/** One Tool Call waiting for an answer. */
export interface ApprovalRequest {
  readonly turnId: TurnId;
  readonly toolCallId: string;
  readonly name: string;
  /**
   * The JSON the Model sent for this Tool Call, without fields the Tool does not declare (the handler
   * never receives them either); not the value its schema decodes. It is plain data, JSON as Effect's
   * `Schema.Json` defines it (see `MessageJson`): a response whose Tool Call parameters are not is
   * refused before any gate.
   */
  readonly params: Schema.Json;
  /** Why the call was asked about, when the decision that asked gave a reason. */
  readonly reason?: string;
}

/** Answers pending Approvals. Only the Tool gate calls it. */
export interface ApproverService {
  /** A defect or throw denies; interruption propagates. */
  readonly decide: (request: ApprovalRequest) => Effect.Effect<ApprovalDecision>;
}

/**
 * Who answers a pending Approval. A Host provides it; the default is nobody, so every ask is
 * denied with a reason the Model is told. Keyed by a stable string because the CLI and a
 * Configuration may load different copies of this package and must still find each other's.
 */
export const Approver = Context.Reference<ApproverService | undefined>("mitome/Approver", {
  defaultValue: () => undefined,
});
