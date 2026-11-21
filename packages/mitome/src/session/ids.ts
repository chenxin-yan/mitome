import { Schema } from "effect";

/** Names one Entry within its Transcript. */
export const EntryId = Schema.NonEmptyString.pipe(Schema.brand("mitome/EntryId"));
export type EntryId = typeof EntryId.Type;

/** Names one Transcript, so a Host can open the conversation again by it. */
export const TranscriptId = Schema.NonEmptyString.pipe(Schema.brand("mitome/TranscriptId"));
export type TranscriptId = typeof TranscriptId.Type;
