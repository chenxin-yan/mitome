// The fixture Configuration's program, as `mitome init` writes one.
import { BunRuntime } from "@effect/platform-bun";
import { terminal } from "@mitome/cli";
import { config } from "./config.ts";
import { keys } from "./keys.ts";

terminal(config, keys).pipe(BunRuntime.runMain);
