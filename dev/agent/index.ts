import { BunRuntime } from "@effect/platform-bun";
import { terminal } from "@mitome/cli";
import { config } from "./config.ts";

// The starter keys `mitome init` writes.
terminal(config, {
  keys: {
    enter: terminal.submit,
    "shift+enter": terminal.newline,
    "ctrl+j": terminal.newline,
    escape: terminal.interrupt,
    "ctrl+d": "/quit",
  },
}).pipe(BunRuntime.runMain);
