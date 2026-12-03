// The Anthropic fixture's program.
import { BunRuntime } from "@effect/platform-bun";
import { terminal } from "@mitome/cli";
import { config } from "./config.ts";

terminal(config, { keys: { enter: terminal.submit } }).pipe(BunRuntime.runMain);
