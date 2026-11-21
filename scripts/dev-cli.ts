#!/usr/bin/env bun
// Runs the `mitome` launcher against the git-ignored .dev-home sandbox (ADR-0030); the program it
// runs imports the built packages.
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const child = Bun.spawn(
  [
    process.execPath,
    join(root, "packages", "cli", "scripts", "mitome.mjs"),
    ...process.argv.slice(2),
  ],
  {
    env: {
      ...process.env,
      MITOME_HOME: join(root, ".dev-home"),
      // A command it prints runs this wrapper again, against the same state.
      MITOME_WRAPPER: "bun run dev:cli",
    },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  },
);
process.exitCode = await child.exited;
