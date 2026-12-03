// The fixture Configuration's program.
import { BunRuntime } from "@effect/platform-bun";
import { terminal } from "@mitome/cli";
import { config } from "./config.ts";

terminal(config).pipe(BunRuntime.runMain);
