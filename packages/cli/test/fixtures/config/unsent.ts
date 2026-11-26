// The fixture Configuration's program with no key that sends the input.
import { BunRuntime } from "@effect/platform-bun";
import { terminal } from "@mitome/cli";
import { config } from "./config.ts";

terminal(config, { keys: { "ctrl+j": terminal.newline, "ctrl+d": "/quit" } }).pipe(
  BunRuntime.runMain,
);
