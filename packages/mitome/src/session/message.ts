import { Effect, Schema } from "effect";
import { Prompt } from "effect/ai";

/**
 * A Message's JSON form: Effect's JSON codec of `Prompt.Message`, written as a JSON string. It
 * states the rule that a Message holds plain data (JSON as Effect's `Schema.Json` defines it):
 * encoding refuses a `Date`, `NaN`, a cycle or a record field whose value is `undefined`, naming the
 * slot that holds it. The kernel keeps each Message as this codec reads it back, and a store uses
 * the same codec, so memory and every store hold the same conversation. `MessageJson.to` is the
 * JSON value without the string, for a store that writes Messages inside a JSON value of its own.
 */
export const MessageJson = Schema.fromJsonString(Schema.toCodecJson(Prompt.Message));

const encode = Schema.encodeEffect(MessageJson);
const decode = Schema.decodeEffect(MessageJson);

/**
 * A Message as the conversation keeps it: written to its JSON form and read back, so the copy kept
 * is plain data, what a store reads back, and later changes to the original reach nothing kept.
 * Fails with the codec's error.
 */
export const keepMessage = (message: Prompt.Message) => Effect.flatMap(encode(message), decode);
