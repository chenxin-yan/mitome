// The fixture Configuration's program.
import { BunRuntime } from "@effect/platform-bun";
import { cli, run } from "@mitome/cli";
import { config } from "./config.ts";

cli(config, { run: run(config) }).pipe(BunRuntime.runMain);
