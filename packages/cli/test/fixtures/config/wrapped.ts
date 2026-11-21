// The fixture Configuration's program, wrapped in work of its own that runs after the Host ends.
import { BunRuntime } from "@effect/platform-bun";
import { Effect } from "effect";
import { cli, run } from "@mitome/cli";
import { record } from "../record.ts";
import { config } from "./config.ts";

cli(config, { run: run(config) }).pipe(
  Effect.ensuring(
    Effect.andThen(
      Effect.sleep("50 millis"),
      Effect.sync(() => record("after")),
    ),
  ),
  BunRuntime.runMain,
);
