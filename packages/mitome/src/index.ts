/**
 * Effect-native Agents, Extensions and Configurations, and the Sessions, Turns, controlled Steps,
 * Provider contract and Approver they run on.
 *
 * @module @mitome/core
 */

// Namespace modules hold only their public names; internals live in modules the root does not export.
export * as Agent from "./agent/agent.js";
export * as Command from "./agent/command.js";
export * as Extension from "./agent/extension.js";
export * as Mitome from "./agent/mitome.js";
export * as Provider from "./session/provider.js";
export * as Session from "./agent/session.js";
export {
  CommandFailedError,
  CommandNotFoundError,
  MitomeClosedError,
  ModelSelectionError,
  SignInMethodError,
  TextMappingError,
  TranscriptSelectionError,
} from "./agent/errors.js";
export { Transcripts } from "./agent/transcripts.js";
export type { TranscriptsService } from "./agent/transcripts.js";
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
