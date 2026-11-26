// The fixture Configuration's program, wrapped in work of its own that runs after the Host ends.
import { BunRuntime } from "@effect/platform-bun";
import { Effect } from "effect";
import { terminal } from "@mitome/cli";
import { record } from "../record.ts";
import { config } from "./config.ts";
import { keys } from "./keys.ts";

terminal(config, keys).pipe(
  Effect.ensuring(
    Effect.andThen(
      Effect.sleep("50 millis"),
      Effect.sync(() => record("after")),
    ),
  ),
  BunRuntime.runMain,
);
