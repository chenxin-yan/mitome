// The fixture Configuration's program, with the keys the terminal tests type.
import { BunRuntime } from "@effect/platform-bun";
import { terminal } from "@mitome/cli";
import { config } from "./config.ts";

terminal(config, { keys: { enter: terminal.submit, "ctrl+d": "/quit" } }).pipe(BunRuntime.runMain);
