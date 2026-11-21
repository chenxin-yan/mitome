/**
 * Effect-native Sessions, Turns, controlled Steps, the Provider contract and the Approver.
 *
 * @module @mitome/core
 */

// Namespace modules hold only their public names; internals live in `session/internal.ts`.
export * as Provider from "./session/provider.js";
export { Approver } from "./session/approver.js";
export type { ApprovalDecision, ApprovalRequest, ApproverService } from "./session/approver.js";
export {
  AbsolutePath,
  configDirectory,
  configDirectoryMessage,
  configuredPath,
  isAbsolutePath,
  joinPath,
  stateDirectory,
  stateDirectoryMessage,
} from "./directories.js";
export { Interaction } from "./session/interaction.js";
export {
  ExecutionLimitError,
  IncompleteStepError,
  InteractionError,
  SessionBusyError,
  SessionFencedError,
  SessionReleasedError,
  SessionSaveError,
  SignInError,
  StepProtocolError,
  ToolRegistrationError,
  TranscriptError,
} from "./session/errors.js";
export { MessageJson } from "./session/message.js";
export type { StepToolResult, ToolCallRequest, ToolDecision } from "./session/gate.js";
export type { CompleteStep, StepResult } from "./session/step.js";
export { EntryId, TranscriptId } from "./session/ids.js";
export { Turn, TurnId } from "./session/turn.js";
export type { ExecutionLimits, ExecutionUsage } from "./session/turn.js";
